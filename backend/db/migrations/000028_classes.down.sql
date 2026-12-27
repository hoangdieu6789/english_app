-- Undoes 000028 (classes, memberships and join attempts are dropped; users with role
-- 'teacher' keep the role: the CHECK on users.role has allowed it since 000024).
BEGIN;
DROP TABLE IF EXISTS class_join_attempts;
DROP TABLE IF EXISTS class_members;
DROP TABLE IF EXISTS classes;
COMMIT;
