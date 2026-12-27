package handler

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
)

// AudioAccess tells who may play a stored audio file (repository.AudioAccessRepository).
type AudioAccess interface {
	AttemptAudioOwned(ctx context.Context, userID uuid.UUID, fileName string) (bool, error)
	LessonAudioVisible(ctx context.Context, userID uuid.UUID, audioPath string) (bool, error)
}

// The files of the audio storage, by kind. Anything else is never served.
var (
	attemptAudioFile = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.wav$`)
	lessonAudioFile  = regexp.MustCompile(`^lessons/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,5}$`)
	ttsClipFile      = regexp.MustCompile(`^tts/[0-9a-f]{40}\.mp3$`)
)

// uploadsCacheControl: the browser may keep a file for a day, shared caches never (the
// answer depends on who asks).
const uploadsCacheControl = "private, max-age=86400"

// UploadsHandler serves the audio storage (GET <prefix>/*) to signed-in learners only:
//   - <uuid>.wav, an attempt recording: only to the learner who made the attempt;
//   - lessons/<uuid>.<ext>, lesson audio: to learners who may open the lesson (shared lessons
//     and their own, the same rule as GET /api/lessons/:id);
//   - tts/<sha1>.mp3, a cached TTS clip of a public text: to any signed-in learner.
//
// Unknown files, files of someone else and missing files are all 404, so the answer does not
// tell whether a file exists. Range requests work (audio seeking): http.ServeContent.
type UploadsHandler struct {
	dir    string
	prefix string // URL prefix, e.g. /uploads
	access AudioAccess
}

// NewUploadsHandler serves the files of dir at the URL prefix (AUDIO_PUBLIC_URL_PREFIX).
func NewUploadsHandler(dir, prefix string, access AudioAccess) *UploadsHandler {
	return &UploadsHandler{dir: dir, prefix: strings.TrimRight(prefix, "/"), access: access}
}

// Routes puts the audio storage at the prefix behind RequireAuth (root: the group of the
// server root). The access cookie has path "/" and SameSite=Lax, so <audio src> on the app's
// own site sends it.
func (h *UploadsHandler) Routes(root *echo.Group, mw RouteMiddleware) {
	root.GET(h.prefix+"/*", h.Serve, mw.RequireAuth)
}

func (h *UploadsHandler) Serve(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	notFound := echo.NewHTTPError(http.StatusNotFound, "not found")
	rel := c.Param("*")
	ctx := c.Request().Context()
	var allowed bool
	switch {
	case attemptAudioFile.MatchString(rel):
		allowed, err = h.access.AttemptAudioOwned(ctx, uid, rel)
	case lessonAudioFile.MatchString(rel):
		allowed, err = h.access.LessonAudioVisible(ctx, uid, rel)
	case ttsClipFile.MatchString(rel):
		allowed = true
	}
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load audio").SetInternal(err)
	}
	if !allowed {
		return notFound
	}
	// rel matched one of the patterns above: no "..", no absolute path.
	f, err := os.Open(filepath.Join(h.dir, filepath.FromSlash(rel)))
	if errors.Is(err, fs.ErrNotExist) {
		return notFound // e.g. deleted by AUDIO_RETENTION_DAYS
	}
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load audio").SetInternal(err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return notFound
	}
	c.Response().Header().Set("Cache-Control", uploadsCacheControl)
	// The type comes from the extension (.wav/.mp3/...); the browser must not guess another
	// (e.g. run an uploaded file as a script or page).
	c.Response().Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(c.Response(), c.Request(), st.Name(), st.ModTime(), f)
	return nil
}
