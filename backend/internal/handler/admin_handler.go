package handler

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/service"
)

// AdminHandler is the admin console API (SUB-001 P1): users, roles, account status, the
// audit log and invites. Every route has RequireAuth + Perm(p): the role is read from the
// database on each request. All writes are POST/PUT/DELETE with a JSON body or none (the
// auth cookies are SameSite=Lax, so a cross-site form cannot send them with a POST).
type AdminHandler struct {
	svc *service.AdminService
}

func NewAdminHandler(svc *service.AdminService) *AdminHandler { return &AdminHandler{svc: svc} }

func (h *AdminHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	guard := func(p rbac.Permission) []echo.MiddlewareFunc {
		return []echo.MiddlewareFunc{mw.RequireAuth, mw.Perm(p)}
	}
	g := api.Group("/admin")
	g.GET("/stats", h.Stats, guard(rbac.UsersRead)...)
	g.GET("/users", h.ListUsers, guard(rbac.UsersRead)...)
	g.GET("/users/:id", h.GetUser, guard(rbac.UsersRead)...)
	g.PUT("/users/:id/role", h.SetRole, guard(rbac.RolesWrite)...)
	g.POST("/users/:id/disable", h.Disable, guard(rbac.UsersWrite)...)
	g.POST("/users/:id/enable", h.Enable, guard(rbac.UsersWrite)...)
	g.POST("/users/:id/revoke-sessions", h.RevokeSessions, guard(rbac.UsersWrite)...)
	g.GET("/audit", h.ListAudit, guard(rbac.AuditRead)...)
	g.GET("/invites", h.ListInvites, guard(rbac.InvitesWrite)...)
	g.POST("/invites", h.CreateInvite, guard(rbac.InvitesWrite)...)
	g.DELETE("/invites/:id", h.RevokeInvite, guard(rbac.InvitesWrite)...)
}

// actor is the signed-in admin (id from the token, role from RequirePermission).
func actor(c echo.Context) (service.Actor, error) {
	uid, err := requireUserID(c)
	if err != nil {
		return service.Actor{}, err
	}
	role, _ := c.Get(middleware.ContextKeyRole).(rbac.Role)
	return service.Actor{ID: uid, Role: role, IP: c.RealIP()}, nil
}

func pathID(c echo.Context) (uuid.UUID, error) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return uuid.UUID{}, echo.NewHTTPError(http.StatusBadRequest, "invalid id")
	}
	return id, nil
}

func queryInt(c echo.Context, name string) int {
	n, _ := strconv.Atoi(c.QueryParam(name))
	return n
}

// adminError maps the admin service errors to answers.
func adminError(c echo.Context, err error, what string) error {
	lang := middleware.RequestLang(c)
	switch {
	case errors.Is(err, service.ErrUserNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	case errors.Is(err, service.ErrInviteNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "invite not found or already revoked")
	case errors.Is(err, service.ErrSelfAction), errors.Is(err, service.ErrOutranked), errors.Is(err, service.ErrInviteRoleDenied):
		return middleware.CodedError(http.StatusForbidden, middleware.CodeForbidden, i18n.T(lang, i18n.MsgForbidden))
	case errors.Is(err, service.ErrRoleNotAllowed), errors.Is(err, service.ErrInviteBadInput):
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	}
	return echo.NewHTTPError(http.StatusInternalServerError, "failed to "+what).SetInternal(err)
}

func (h *AdminHandler) Stats(c echo.Context) error {
	o, err := h.svc.Overview(c.Request().Context())
	if err != nil {
		return adminError(c, err, "load stats")
	}
	return c.JSON(http.StatusOK, toAdminStatsJSON(o))
}

// ListUsers: GET /admin/users?q=&role=&status=active|disabled&page=&pageSize=.
func (h *AdminHandler) ListUsers(c echo.Context) error {
	f := domain.UserFilter{Query: c.QueryParam("q")}
	if len(f.Query) > 254 {
		return echo.NewHTTPError(http.StatusBadRequest, "search is too long")
	}
	if r := c.QueryParam("role"); r != "" {
		if !rbac.Valid(rbac.Role(r)) {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid role")
		}
		f.Role = r
	}
	switch c.QueryParam("status") {
	case "":
	case "active":
		f.Disabled = new(bool)
	case "disabled":
		t := true
		f.Disabled = &t
	default:
		return echo.NewHTTPError(http.StatusBadRequest, "invalid status")
	}
	var page, size int
	f.Limit, f.Offset, page, size = service.Page(queryInt(c, "page"), queryInt(c, "pageSize"))
	users, total, err := h.svc.ListUsers(c.Request().Context(), f)
	if err != nil {
		return adminError(c, err, "list users")
	}
	return c.JSON(http.StatusOK, toAdminUserListJSON(users, total, page, size))
}

func (h *AdminHandler) GetUser(c echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	d, err := h.svc.GetUser(c.Request().Context(), id)
	if err != nil {
		return adminError(c, err, "load user")
	}
	return c.JSON(http.StatusOK, toAdminUserDetailJSON(d))
}

type setRoleRequest struct {
	Role   string `json:"role" validate:"required"`
	Reason string `json:"reason" validate:"max=200"`
}

type reasonRequest struct {
	Reason string `json:"reason" validate:"max=200"`
}

// SetRole: PUT /admin/users/:id/role {"role": "learner"|"admin", "reason"}. Owner only.
func (h *AdminHandler) SetRole(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req setRoleRequest
	if err := bindValid(c, &req, "invalid request body", "role is required; reason at most 200 characters"); err != nil {
		return err
	}
	if err := h.svc.SetRole(c.Request().Context(), a, id, rbac.Role(req.Role), req.Reason); err != nil {
		return adminError(c, err, "set role")
	}
	return h.GetUser(c)
}

func (h *AdminHandler) setDisabled(c echo.Context, disabled bool) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req reasonRequest
	if c.Request().ContentLength != 0 {
		if err := bindValid(c, &req, "invalid request body", "reason at most 200 characters"); err != nil {
			return err
		}
	}
	if err := h.svc.SetDisabled(c.Request().Context(), a, id, disabled, req.Reason); err != nil {
		return adminError(c, err, "change account status")
	}
	return h.GetUser(c)
}

// Disable: POST /admin/users/:id/disable {"reason"?}. Signs the user out everywhere.
func (h *AdminHandler) Disable(c echo.Context) error { return h.setDisabled(c, true) }

// Enable: POST /admin/users/:id/enable {"reason"?}.
func (h *AdminHandler) Enable(c echo.Context) error { return h.setDisabled(c, false) }

// RevokeSessions: POST /admin/users/:id/revoke-sessions.
func (h *AdminHandler) RevokeSessions(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	if err := h.svc.RevokeSessions(c.Request().Context(), a, id); err != nil {
		return adminError(c, err, "revoke sessions")
	}
	return c.NoContent(http.StatusNoContent)
}

// ListAudit: GET /admin/audit?actor=<uuid>&targetType=&targetId=&action=&page=&pageSize=.
func (h *AdminHandler) ListAudit(c echo.Context) error {
	f := domain.AuditFilter{
		TargetType: c.QueryParam("targetType"), TargetID: c.QueryParam("targetId"),
		Action: c.QueryParam("action"),
	}
	if len(f.TargetType) > 40 || len(f.TargetID) > 80 || len(f.Action) > 60 {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid filter")
	}
	if s := c.QueryParam("actor"); s != "" {
		id, err := uuid.Parse(s)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid actor")
		}
		f.ActorID = &id
	}
	var page, size int
	f.Limit, f.Offset, page, size = service.Page(queryInt(c, "page"), queryInt(c, "pageSize"))
	entries, total, err := h.svc.ListAudit(c.Request().Context(), f)
	if err != nil {
		return adminError(c, err, "list audit log")
	}
	return c.JSON(http.StatusOK, toAuditListJSON(entries, total, page, size))
}

func (h *AdminHandler) ListInvites(c echo.Context) error {
	is, err := h.svc.ListInvites(c.Request().Context())
	if err != nil {
		return adminError(c, err, "list invites")
	}
	return c.JSON(http.StatusOK, toInviteListJSON(is, time.Now()))
}

type createInviteRequest struct {
	Email   string `json:"email" validate:"max=254"`
	Role    string `json:"role"`
	MaxUses int    `json:"maxUses"`
	Days    int    `json:"days"`
	Note    string `json:"note" validate:"max=600"`
	Label   string `json:"label" validate:"max=80"` // P1-a; the service checks [a-z0-9:_-]{1,40}
}

// CreateInvite: POST /admin/invites {"email"?, "role"?, "maxUses"?, "days"?, "note"?}. The
// answer has the token and link: they are not stored and cannot be shown again.
func (h *AdminHandler) CreateInvite(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	var req createInviteRequest
	if err := bindValid(c, &req, "invalid request body", "invalid invite"); err != nil {
		return err
	}
	created, err := h.svc.CreateInvite(c.Request().Context(), a, service.InviteInput{
		Email: strings.TrimSpace(req.Email), Role: rbac.Role(req.Role), MaxUses: req.MaxUses, Days: req.Days, Note: req.Note, Label: req.Label,
	})
	if err != nil {
		return adminError(c, err, "create invite")
	}
	return c.JSON(http.StatusCreated, createdInviteJSON{
		Invite: toInviteJSON(created.Invite, time.Now()), Token: created.Token, Link: created.Link,
	})
}

// RevokeInvite: DELETE /admin/invites/:id.
func (h *AdminHandler) RevokeInvite(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	if err := h.svc.RevokeInvite(c.Request().Context(), a, id); err != nil {
		return adminError(c, err, "revoke invite")
	}
	return c.NoContent(http.StatusNoContent)
}
