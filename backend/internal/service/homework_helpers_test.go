package service

import (
	"time"

	"github.com/jackc/pgx/v5/pgtype"
)

func pgFloat(v float32) pgtype.Float4     { return pgtype.Float4{Float32: v, Valid: true} }
func pgFloatNull() pgtype.Float4          { return pgtype.Float4{} }
func pgText(s string) pgtype.Text         { return pgtype.Text{String: s, Valid: s != ""} }
func pgTS(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }
func pgTSNull() pgtype.Timestamptz        { return pgtype.Timestamptz{} }
