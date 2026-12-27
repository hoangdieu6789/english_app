// Package layering checks the import rules of the README: domain, repository, service and
// i18n know nothing about HTTP (no Echo); only handler, middleware and cmd/api do.
package layering

import (
	"os/exec"
	"strings"
	"testing"
)

func TestServicesDoNotImportEcho(t *testing.T) {
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go tool not in PATH")
	}
	for _, pkg := range []string{"domain", "i18n", "repository", "service", "rubric", "vocab", "storage", "safego"} {
		out, err := exec.Command(goBin, "list", "-deps", "englishapp/backend/internal/"+pkg).CombinedOutput()
		if err != nil {
			t.Fatalf("go list %s: %v\n%s", pkg, err, out)
		}
		for _, dep := range strings.Fields(string(out)) {
			if strings.HasPrefix(dep, "github.com/labstack/") {
				t.Errorf("internal/%s depends on %s", pkg, dep)
			}
		}
	}
}
