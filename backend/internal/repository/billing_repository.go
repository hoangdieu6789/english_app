package repository

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository/sqlcgen"
)

// Billing is the data of SUB-001 P2: plans and limits, subscription blocks, usage counters,
// usage/product events, mock-test sessions and orders. The queries are db/queries/billing.sql
// (sqlc); every time is passed in, so the services can run on a fake clock.
type Billing struct {
	*sqlcgen.Queries
	pool *pgxpool.Pool // nil inside a transaction
}

// NewBilling returns the billing data on pool.
func NewBilling(pool *pgxpool.Pool) *Billing {
	return &Billing{Queries: sqlcgen.New(pool), pool: pool}
}

// InTx runs fn with a Billing bound to one transaction (commit on nil, rollback on error).
// Do not nest: inside fn, b.InTx is not available.
func (b *Billing) InTx(ctx context.Context, fn func(tx *Billing) error) error {
	if b.pool == nil {
		return errors.New("billing: nested transaction")
	}
	return WithTx(ctx, b.pool, func(q *sqlcgen.Queries) error { return fn(&Billing{Queries: q}) })
}

// InsertAudit writes an audit row on the same connection (the transaction, inside InTx).
func (b *Billing) InsertAudit(ctx context.Context, rec domain.AuditRecord) error {
	return (&adminRepository{q: b.Queries}).InsertAudit(ctx, rec)
}

// IsNoRows reports a query that returned no row (e.g. ReserveUsage over the limit).
func IsNoRows(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

// TS converts a time to a timestamptz parameter.
func TS(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

// Date converts a time to a date parameter (its UTC calendar day).
func Date(t time.Time) pgtype.Date {
	u := t.UTC()
	return pgtype.Date{Time: time.Date(u.Year(), u.Month(), u.Day(), 0, 0, 0, 0, time.UTC), Valid: true}
}

// Text is an optional text parameter ("" = NULL).
func Text(s string) pgtype.Text { return pgtype.Text{String: s, Valid: s != ""} }

// UUIDParam is an optional uuid parameter (nil = NULL).
func UUIDParam(id *uuid.UUID) pgtype.UUID { return optUUID(id) }

// Int8Ptr is the value of a nullable bigint (nil = NULL).
func Int8Ptr(v pgtype.Int8) *int64 {
	if !v.Valid {
		return nil
	}
	n := v.Int64
	return &n
}

// Int8 is an optional bigint parameter (nil = NULL).
func Int8(v *int64) pgtype.Int8 {
	if v == nil {
		return pgtype.Int8{}
	}
	return pgtype.Int8{Int64: *v, Valid: true}
}

// Numeric converts units to a NUMERIC(12,2) parameter.
func Numeric(f float64) pgtype.Numeric {
	var n pgtype.Numeric
	_ = n.Scan(strconv.FormatFloat(f, 'f', 2, 64))
	return n
}

// TimePtr is a nullable timestamptz as a pointer (nil = NULL).
func TimePtr(t pgtype.Timestamptz) *time.Time {
	if !t.Valid {
		return nil
	}
	v := t.Time
	return &v
}

// UUIDPtr is a nullable uuid as a pointer.
func UUIDPtr(id pgtype.UUID) *uuid.UUID { return uuidPtr(id) }
