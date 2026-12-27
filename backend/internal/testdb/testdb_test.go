package testdb

import "testing"

func TestLookup(t *testing.T) {
	cases := []struct {
		env        map[string]string
		url        string
		fail, skip bool
	}{
		{env: map[string]string{"TEST_DATABASE_URL": "postgres://x"}, url: "postgres://x"},
		{env: map[string]string{"TEST_DATABASE_URL": "postgres://x", "CI_REQUIRE_DB": "1"}, url: "postgres://x"},
		{env: map[string]string{}, skip: true},
		{env: map[string]string{"CI_REQUIRE_DB": "0"}, skip: true},
		{env: map[string]string{"CI_REQUIRE_DB": "false"}, skip: true},
		{env: map[string]string{"CI_REQUIRE_DB": "1"}, fail: true},
		{env: map[string]string{"CI_REQUIRE_DB": "true"}, fail: true},
	}
	for _, c := range cases {
		url, reason, fail := lookup(func(k string) string { return c.env[k] })
		if url != c.url || fail != c.fail || (url == "" && reason == "") || (url != "" && reason != "") {
			t.Errorf("lookup(%v) = (%q, %q, %t)", c.env, url, reason, fail)
		}
		if skip := url == "" && !fail; skip != c.skip {
			t.Errorf("lookup(%v): skip = %t, want %t", c.env, skip, c.skip)
		}
	}
}
