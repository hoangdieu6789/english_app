package rbac

import "testing"

// TestPermissionMatrix pins the whole role × permission table: a change to the map must
// change this table too (reviewed in the diff).
func TestPermissionMatrix(t *testing.T) {
	want := map[Role][]Permission{
		Owner: {UsersRead, UsersWrite, RolesWrite, AuditRead, InvitesWrite, UsersGrant, PlansWrite, BillingRead, BillingWrite,
			ClassesManage, ClassProgressRead, AdminClassesRead},
		Admin:   {UsersRead, UsersWrite, AuditRead, InvitesWrite, UsersGrant, BillingRead, AdminClassesRead},
		Teacher: {ClassesManage, ClassProgressRead},
		Learner: nil,
		"":      nil,
		"root":  nil,
		"OWNER": nil, // case matters: the DB CHECK only allows lower case
	}
	for role, perms := range want {
		has := map[Permission]bool{}
		for _, p := range perms {
			has[p] = true
		}
		for _, p := range All() {
			if got := Can(role, p); got != has[p] {
				t.Errorf("Can(%q, %q) = %t, want %t", role, p, got, has[p])
			}
		}
		if Can(role, "admin.unknown") {
			t.Errorf("%q has an unknown permission", role)
		}
	}
}

func TestAssignableAndRank(t *testing.T) {
	for _, r := range []Role{Owner, "", "root"} {
		if Assignable(r) || InviteRole(r) {
			t.Errorf("Assignable/InviteRole(%q) = true", r)
		}
	}
	for _, r := range []Role{Admin, Teacher, Learner} {
		if !Assignable(r) {
			t.Errorf("Assignable(%q) = false", r)
		}
	}
	if InviteRole(Teacher) || !InviteRole(Admin) || !InviteRole(Learner) {
		t.Error("InviteRole: only admin and learner invites")
	}
	if !(Rank(Owner) > Rank(Admin) && Rank(Admin) > Rank(Learner) && Rank(Learner) == Rank(Teacher) && Rank("x") == 0) {
		t.Fatal("rank order broken")
	}
	if !Valid(Teacher) || Valid("root") {
		t.Fatal("Valid broken")
	}
	if !IsStaff(Owner) || !IsStaff(Admin) || IsStaff(Learner) || IsStaff(Teacher) {
		t.Fatal("IsStaff broken")
	}
}
