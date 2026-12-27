package repository

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/repository/sqlcgen"
)

// AudioAccessRepository answers who may play a file of the audio storage (GET /uploads/*).
// Every table that points at a stored file: pronunciation_attempts.audio_url (learner
// recordings, <uuid>.wav) and lessons.audio_path (lesson audio, lessons/<uuid>.<ext>).
type AudioAccessRepository interface {
	// AttemptAudioOwned: fileName (<uuid>.wav) is the recording of one of the user's attempts.
	AttemptAudioOwned(ctx context.Context, userID uuid.UUID, fileName string) (bool, error)
	// LessonAudioVisible: audioPath (lessons/<uuid>.<ext>) is the audio of a lesson the user
	// may open (shared, or their own), the same rule as GetLesson.
	LessonAudioVisible(ctx context.Context, userID uuid.UUID, audioPath string) (bool, error)
}

type audioAccessRepository struct{ q *sqlcgen.Queries }

func NewAudioAccessRepository(pool *pgxpool.Pool) AudioAccessRepository {
	return &audioAccessRepository{q: sqlcgen.New(pool)}
}

func (r *audioAccessRepository) AttemptAudioOwned(ctx context.Context, userID uuid.UUID, fileName string) (bool, error) {
	return r.q.AttemptAudioOwned(ctx, sqlcgen.AttemptAudioOwnedParams{UserID: userID, FileName: fileName})
}

func (r *audioAccessRepository) LessonAudioVisible(ctx context.Context, userID uuid.UUID, audioPath string) (bool, error) {
	return r.q.LessonAudioVisible(ctx, sqlcgen.LessonAudioVisibleParams{AudioPath: audioPath, UserID: pgtype.UUID{Bytes: userID, Valid: true}})
}
