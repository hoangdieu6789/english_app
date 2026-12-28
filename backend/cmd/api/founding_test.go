package main

import "testing"

func TestParseFoundingArgs(t *testing.T) {
	o, err := parseFoundingArgs(nil)
	if err != nil || !o.DryRun || o.Days != 30 || o.Again || o.CreatedBefore != nil {
		t.Fatalf("defaults: %+v %v", o, err)
	}
	o, err = parseFoundingArgs([]string{"--yes", "--again", "--days", "14", "--created-before", "2027-01-15T00:00:00+07:00"})
	if err != nil || o.DryRun || !o.Again || o.Days != 14 || o.CreatedBefore == nil || o.CreatedBefore.UTC().Day() != 14 {
		t.Fatalf("flags: %+v %v", o, err)
	}
	for _, bad := range [][]string{{"--days"}, {"--days", "0"}, {"--created-before", "yesterday"}, {"--force"}} {
		if _, err := parseFoundingArgs(bad); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
}
