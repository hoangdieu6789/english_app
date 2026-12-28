package handler

import (
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/service"
)

// ClassJoinsPerMinute is the per-IP limit of the join-code routes (preview + join), on top of
// the per-learner limit of wrong codes in Postgres (service.ClassJoinAttempts per 15 min).
const ClassJoinsPerMinute = 30

// ClassHandler is the teachers and classes API (SUB-001 P4).
//   - /api/teacher/*: RequireAuth + Perm(classes.manage) or Perm(class.progress.read) (role
//     read from the DB per request); the service filters every query by teacher_id = the
//     signed-in user, so another teacher's class is 404.
//   - /api/classes/*: any signed-in user (learner side: preview a code, join with consent,
//     my classes, leave). Preview and join have a per-IP limit and a per-learner limit.
//   - GET /api/admin/classes: Perm(admin.classes.read).
type ClassHandler struct {
	svc *service.ClassService
}

func NewClassHandler(svc *service.ClassService) *ClassHandler { return &ClassHandler{svc: svc} }

func (h *ClassHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	guard := func(p rbac.Permission) []echo.MiddlewareFunc {
		return []echo.MiddlewareFunc{mw.RequireAuth, mw.Perm(p)}
	}
	t := api.Group("/teacher")
	t.GET("/classes", h.List, guard(rbac.ClassesManage)...)
	t.POST("/classes", h.Create, guard(rbac.ClassesManage)...)
	t.GET("/classes/:id", h.Get, guard(rbac.ClassesManage)...)
	t.PATCH("/classes/:id", h.Update, guard(rbac.ClassesManage)...)
	t.DELETE("/classes/:id", h.Delete, guard(rbac.ClassesManage)...)
	t.POST("/classes/:id/code", h.RegenerateCode, guard(rbac.ClassesManage)...)
	t.DELETE("/classes/:id/code", h.DisableCode, guard(rbac.ClassesManage)...)
	t.GET("/classes/:id/members", h.Members, guard(rbac.ClassesManage)...)
	t.DELETE("/classes/:id/members/:userId", h.RemoveMember, guard(rbac.ClassesManage)...)
	t.GET("/classes/:id/progress", h.Progress, guard(rbac.ClassProgressRead)...)

	joinMW := []echo.MiddlewareFunc{mw.RequireAuth}
	if mw.ClassJoinLimit != nil {
		joinMW = append(joinMW, mw.ClassJoinLimit)
	}
	l := api.Group("/classes")
	l.GET("", h.MyClasses, mw.RequireAuth)
	l.POST("/preview", h.Preview, joinMW...)
	l.POST("/join", h.Join, joinMW...)
	l.POST("/:id/leave", h.Leave, mw.RequireAuth)

	api.GET("/admin/classes", h.AdminList, guard(rbac.AdminClassesRead)...)
}

// classErr maps the class service errors to answers ({code, message}).
func classErr(c echo.Context, err error, what string) error {
	lang := middleware.RequestLang(c)
	coded := func(status int, code, msg string) error {
		return middleware.CodedError(status, code, i18n.T(lang, msg))
	}
	switch {
	case errors.Is(err, service.ErrClassNotFound):
		return coded(http.StatusNotFound, "class_not_found", i18n.MsgClassNotFound)
	case errors.Is(err, service.ErrClassMemberAbsent):
		return coded(http.StatusNotFound, "member_not_found", i18n.MsgClassMemberAbsent)
	case errors.Is(err, service.ErrClassNameBlank):
		return coded(http.StatusBadRequest, "class_name_blank", i18n.MsgClassNameBlank)
	case errors.Is(err, service.ErrClassNameHidden):
		return coded(http.StatusBadRequest, "class_name_hidden", i18n.MsgClassNameHidden)
	case errors.Is(err, service.ErrClassInvalid):
		return coded(http.StatusBadRequest, "class_invalid", i18n.MsgClassInvalid)
	case errors.Is(err, service.ErrClassTooMany):
		return coded(http.StatusConflict, "class_too_many", i18n.MsgClassTooMany)
	case errors.Is(err, service.ErrClassArchived):
		return coded(http.StatusConflict, "class_archived", i18n.MsgClassArchived)
	case errors.Is(err, service.ErrClassHasPaidSeats):
		return coded(http.StatusConflict, "class_has_paid_seats", i18n.MsgClassHasPaidSeats)
	case errors.Is(err, service.ErrClassCodeInvalid):
		return coded(http.StatusNotFound, "class_code_invalid", i18n.MsgClassCodeInvalid)
	case errors.Is(err, service.ErrClassJoinLimited):
		return coded(http.StatusTooManyRequests, "class_join_limited", i18n.MsgClassJoinLimit)
	case errors.Is(err, service.ErrClassConsent):
		return coded(http.StatusBadRequest, "consent_required", i18n.MsgClassConsent)
	case errors.Is(err, service.ErrClassConsentStale):
		return coded(http.StatusConflict, "consent_outdated", i18n.MsgClassConsentOutdated)
	case errors.Is(err, service.ErrClassFull):
		return coded(http.StatusConflict, "class_full", i18n.MsgClassFull)
	case errors.Is(err, service.ErrClassOwn):
		return coded(http.StatusConflict, "class_own", i18n.MsgClassOwn)
	case errors.Is(err, service.ErrClassRemoved):
		return coded(http.StatusForbidden, "class_removed", i18n.MsgClassRemoved)
	case errors.Is(err, service.ErrClassCodeDays):
		return coded(http.StatusBadRequest, "class_code_days", i18n.MsgClassCodeDays)
	case errors.Is(err, service.ErrClassForbidden):
		return coded(http.StatusForbidden, middleware.CodeForbidden, i18n.MsgForbidden)
	}
	return echo.NewHTTPError(http.StatusInternalServerError, "failed to "+what).SetInternal(err)
}

// --- teacher ---

func (h *ClassHandler) List(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	cs, err := h.svc.List(c.Request().Context(), a)
	if err != nil {
		return classErr(c, err, "list classes")
	}
	out := teacherClassListJSON{Classes: make([]teacherClassJSON, 0, len(cs))}
	for i := range cs {
		out.Classes = append(out.Classes, h.toTeacherClassJSON(&cs[i]))
	}
	return c.JSON(http.StatusOK, out)
}

type classNameRequest struct {
	Name string `json:"name" validate:"max=400"`
}

func (h *ClassHandler) Create(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	var req classNameRequest
	if err := bindValid(c, &req, "invalid request body", "invalid class"); err != nil {
		return err
	}
	cl, err := h.svc.Create(c.Request().Context(), a, req.Name)
	if err != nil {
		return classErr(c, err, "create class")
	}
	return c.JSON(http.StatusCreated, h.toTeacherClassJSON(cl))
}

func (h *ClassHandler) Get(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	cl, err := h.svc.Get(c.Request().Context(), a, id)
	if err != nil {
		return classErr(c, err, "load class")
	}
	return c.JSON(http.StatusOK, h.toTeacherClassJSON(cl))
}

type classUpdateRequest struct {
	Name     *string `json:"name" validate:"omitempty,max=400"`
	Archived *bool   `json:"archived"`
}

// Update: PATCH /teacher/classes/:id {"name"?, "archived"?}.
func (h *ClassHandler) Update(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req classUpdateRequest
	if err := bindValid(c, &req, "invalid request body", "invalid class"); err != nil {
		return err
	}
	cl, err := h.svc.Update(c.Request().Context(), a, id, service.ClassUpdate{Name: req.Name, Archived: req.Archived})
	if err != nil {
		return classErr(c, err, "update class")
	}
	return c.JSON(http.StatusOK, h.toTeacherClassJSON(cl))
}

func (h *ClassHandler) Delete(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	if err := h.svc.Delete(c.Request().Context(), a, id); err != nil {
		return classErr(c, err, "delete class")
	}
	return c.NoContent(http.StatusNoContent)
}

type classCodeRequest struct {
	Days int `json:"days"`
}

// RegenerateCode: POST /teacher/classes/:id/code {"days"?} → a new code; the old one stops.
func (h *ClassHandler) RegenerateCode(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req classCodeRequest
	if c.Request().ContentLength != 0 {
		if err := bindValid(c, &req, "invalid request body", "invalid class"); err != nil {
			return err
		}
	}
	cl, err := h.svc.RegenerateCode(c.Request().Context(), a, id, req.Days)
	if err != nil {
		return classErr(c, err, "make a join code")
	}
	return c.JSON(http.StatusOK, h.toTeacherClassJSON(cl))
}

// DisableCode: DELETE /teacher/classes/:id/code → joining off.
func (h *ClassHandler) DisableCode(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	cl, err := h.svc.DisableCode(c.Request().Context(), a, id)
	if err != nil {
		return classErr(c, err, "turn the join code off")
	}
	return c.JSON(http.StatusOK, h.toTeacherClassJSON(cl))
}

func (h *ClassHandler) Members(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	ms, err := h.svc.Members(c.Request().Context(), a, id)
	if err != nil {
		return classErr(c, err, "list members")
	}
	out := classMemberListJSON{Members: make([]classMemberJSON, 0, len(ms))}
	for _, m := range ms {
		out.Members = append(out.Members, classMemberJSON{UserID: m.UserID.String(), Email: m.Email, JoinedAt: m.JoinedAt.UTC()})
	}
	return c.JSON(http.StatusOK, out)
}

func (h *ClassHandler) RemoveMember(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	uid, err := uuid.Parse(c.Param("userId"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid user id")
	}
	if err := h.svc.RemoveMember(c.Request().Context(), a, id, uid); err != nil {
		return classErr(c, err, "remove member")
	}
	return c.NoContent(http.StatusNoContent)
}

// Progress: GET /teacher/classes/:id/progress?tz= → the summary of every current member.
func (h *ClassHandler) Progress(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	_, loc, err := progressTZ(c)
	if err != nil {
		return err
	}
	cl, rows, err := h.svc.Progress(c.Request().Context(), a, id, loc)
	if err != nil {
		return classErr(c, err, "load class progress")
	}
	return c.JSON(http.StatusOK, toClassProgressJSON(cl, rows, time.Now()))
}

// --- learner ---

func (h *ClassHandler) MyClasses(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	cs, err := h.svc.MyClasses(c.Request().Context(), uid)
	if err != nil {
		return classErr(c, err, "list your classes")
	}
	out := learnerClassListJSON{Classes: make([]learnerClassJSON, 0, len(cs)), ConsentVersion: service.ClassConsentVersion}
	for _, cl := range cs {
		out.Classes = append(out.Classes, toLearnerClassJSON(cl))
	}
	return c.JSON(http.StatusOK, out)
}

type classCodeBody struct {
	Code    string `json:"code" validate:"max=40"`
	Consent bool   `json:"consent"`
	// ConsentVersion: the version of the consent text the page showed (join only).
	ConsentVersion string `json:"consentVersion" validate:"max=40"`
}

// Preview: POST /classes/preview {"code"} → who the class and the teacher are (shown with the
// consent text). The code is in the body, never in a URL.
func (h *ClassHandler) Preview(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req classCodeBody
	if err := bindValid(c, &req, "invalid request body", "invalid code"); err != nil {
		return err
	}
	cl, err := h.svc.Preview(c.Request().Context(), uid, req.Code)
	if err != nil {
		return classErr(c, err, "check the class code")
	}
	return c.JSON(http.StatusOK, classPreviewJSON{
		Name: cl.Name, TeacherEmail: cl.TeacherEmail, ConsentVersion: service.ClassConsentVersion,
		Shares: classSharedFields,
	})
}

// Join: POST /classes/join {"code", "consent": true}.
func (h *ClassHandler) Join(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req classCodeBody
	if err := bindValid(c, &req, "invalid request body", "invalid code"); err != nil {
		return err
	}
	cl, err := h.svc.Join(c.Request().Context(), uid, req.Code, req.Consent, req.ConsentVersion, c.RealIP())
	if err != nil {
		return classErr(c, err, "join the class")
	}
	return c.JSON(http.StatusOK, toLearnerClassJSON(*cl))
}

// Leave: POST /classes/:id/leave.
func (h *ClassHandler) Leave(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	if err := h.svc.Leave(c.Request().Context(), uid, id, c.RealIP()); err != nil {
		return classErr(c, err, "leave the class")
	}
	return c.NoContent(http.StatusNoContent)
}

// --- admin ---

// AdminList: GET /admin/classes?q=&page=&pageSize=.
func (h *ClassHandler) AdminList(c echo.Context) error {
	f := domain.ClassFilter{Query: c.QueryParam("q")}
	if len(f.Query) > 254 {
		return echo.NewHTTPError(http.StatusBadRequest, "search is too long")
	}
	var page, size int
	f.Limit, f.Offset, page, size = service.Page(queryInt(c, "page"), queryInt(c, "pageSize"))
	cs, total, err := h.svc.AdminList(c.Request().Context(), f)
	if err != nil {
		return classErr(c, err, "list classes")
	}
	out := adminClassListJSON{Classes: make([]adminClassJSON, 0, len(cs)), Total: total, Page: page, PageSize: size}
	for _, cl := range cs {
		out.Classes = append(out.Classes, adminClassJSON{
			ID: cl.ID.String(), Name: cl.Name, TeacherID: cl.TeacherID.String(), TeacherEmail: cl.TeacherEmail,
			Archived: cl.ArchivedAt != nil, CreatedAt: cl.CreatedAt.UTC(), CodeActive: cl.CodeActive, MemberCount: cl.MemberCount,
		})
	}
	return c.JSON(http.StatusOK, out)
}
