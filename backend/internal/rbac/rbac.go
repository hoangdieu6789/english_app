// Package rbac is the role → permission map of the app (SUB-001 P1). One global role per
// user (users.role); permissions live here in code, deny by default. Free vs Premium are
// plans (P2), never roles. Admin routes check the role in the database on every request
// (middleware.JWTAuth.RequirePermission), so a change works at once.
package rbac

// Role is users.role.
type Role string

const (
	Owner   Role = "owner"
	Admin   Role = "admin"
	Teacher Role = "teacher" // P4: owns classes; set by the owner only (admin.roles.write)
	Learner Role = "learner"
)

// Permission is one admin capability.
type Permission string

const (
	// UsersRead: list users, view a user and their usage, the overview stats.
	UsersRead Permission = "admin.users.read"
	// UsersWrite: disable, enable, revoke sessions (only users ranked below the actor).
	UsersWrite Permission = "admin.users.write"
	// RolesWrite: set a user's role to learner or admin; create admin invites.
	RolesWrite Permission = "admin.roles.write"
	// AuditRead: the audit log.
	AuditRead Permission = "admin.audit.read"
	// InvitesWrite: list, create and revoke invites.
	InvitesWrite Permission = "admin.invites.write"
	// UsersGrant (P2): give plan days (grants, manual-payment grants).
	UsersGrant Permission = "admin.users.grant"
	// PlansWrite (P2): edit plan limits and prices.
	PlansWrite Permission = "admin.plans.write"
	// BillingRead (P2): orders, usage & cost, the KPI overview.
	BillingRead Permission = "admin.billing.read"
	// BillingWrite (P2): mark an order paid by hand, cancel an order.
	BillingWrite Permission = "admin.billing.write"
	// ClassesManage (P4): create, rename, archive, delete OWN classes, their join codes and
	// members. Ownership is checked in SQL (teacher_id = the signed-in user) on every query.
	ClassesManage Permission = "classes.manage"
	// ClassProgressRead (P4): the summary progress (streak, counts, averages, band estimate,
	// last active) of the CURRENT members of OWN classes. Never audio, transcripts or single
	// attempts.
	ClassProgressRead Permission = "class.progress.read"
	// AdminClassesRead (P4): the admin list of all classes (name, teacher, member count; no
	// codes, no member data).
	AdminClassesRead Permission = "admin.classes.read"
)

// permissions is the whole matrix. A role or permission that is not here has nothing.
var permissions = map[Role]map[Permission]bool{
	Owner: {UsersRead: true, UsersWrite: true, RolesWrite: true, AuditRead: true, InvitesWrite: true,
		UsersGrant: true, PlansWrite: true, BillingRead: true, BillingWrite: true,
		ClassesManage: true, ClassProgressRead: true, AdminClassesRead: true},
	Admin: {UsersRead: true, UsersWrite: true, AuditRead: true, InvitesWrite: true, UsersGrant: true, BillingRead: true,
		AdminClassesRead: true},
	// Teacher: own classes only. An admin is not a teacher: admins see the class list
	// (admin.classes.read) but never a class's member progress.
	Teacher: {ClassesManage: true, ClassProgressRead: true},
}

// All lists every permission (for tests and docs).
func All() []Permission {
	return []Permission{UsersRead, UsersWrite, RolesWrite, AuditRead, InvitesWrite, UsersGrant, PlansWrite, BillingRead, BillingWrite,
		ClassesManage, ClassProgressRead, AdminClassesRead}
}

// Can reports whether role has p. Unknown roles have nothing.
func Can(role Role, p Permission) bool { return permissions[role][p] }

// Valid reports whether r is a role the users table accepts.
func Valid(r Role) bool {
	switch r {
	case Owner, Admin, Teacher, Learner:
		return true
	}
	return false
}

// Assignable reports whether r may be set through PUT /admin/users/:id/role (owner only:
// admin.roles.write). Owner is never assignable there (only the one-off `api set-owner`
// command makes an owner). Teacher is assignable since P4.
func Assignable(r Role) bool { return r == Admin || r == Teacher || r == Learner }

// InviteRole reports whether an invite may give r. Teachers are not invited: the owner marks
// an existing account as teacher (plan default answer 9), so invites stay admin or learner
// (the invites table CHECK says the same).
func InviteRole(r Role) bool { return r == Admin || r == Learner }

// Rank orders roles for "may act on": an actor may change or disable only users ranked below
// them, so an admin cannot touch another admin or the owner.
func Rank(r Role) int {
	switch r {
	case Owner:
		return 3
	case Admin:
		return 2
	case Teacher, Learner:
		return 1
	}
	return 0
}

// IsStaff reports whether the role sees the admin console (owner or admin).
func IsStaff(r Role) bool { return r == Owner || r == Admin }
