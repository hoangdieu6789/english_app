package handler

import (
	"net/http"
	"strings"

	"github.com/go-playground/validator/v10"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/service"
)

// validate checks the `validate` tags of request structs (go-playground/validator). Rules
// that need data (a lesson's lines, a learner's deck) stay in the services.
var validate = newValidator()

// maxWordBytes: POST /pronunciation/word takes one word of at most this many bytes.
const maxWordBytes = 40

func newValidator() *validator.Validate {
	v := validator.New()
	// sample_voice: one of service.SampleVoices (PUT /settings/sample-voice).
	must(v.RegisterValidation("sample_voice", func(fl validator.FieldLevel) bool {
		return service.ValidSampleVoice(fl.Field().String())
	}))
	// one_word: a non-empty word of at most maxWordBytes bytes without spaces, tabs or newlines.
	must(v.RegisterValidation("one_word", func(fl validator.FieldLevel) bool {
		w := fl.Field().String()
		return w != "" && len(w) <= maxWordBytes && !strings.ContainsAny(w, " \t\n")
	}))
	return v
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}

// bindValid binds the request body into req and checks its validate tags. A body that does
// not bind is a 400 with bindMsg, a value that breaks a rule a 400 with invalidMsg.
func bindValid(c echo.Context, req any, bindMsg, invalidMsg string) error {
	if err := c.Bind(req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, bindMsg)
	}
	if err := validate.Struct(req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, invalidMsg)
	}
	return nil
}
