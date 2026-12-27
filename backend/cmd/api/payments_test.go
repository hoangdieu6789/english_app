package main

import (
	"testing"

	"englishapp/backend/internal/service"
	"englishapp/backend/pkg/config"
)

func TestPaymentProviderFromConfig(t *testing.T) {
	cases := []struct {
		name    string
		cfg     config.Config
		want    string // "", "payos", "fake"
		wantErr bool
	}{
		{"all empty = off", config.Config{}, "", false},
		{"all set = payOS", config.Config{PayOSClientID: "c", PayOSAPIKey: "k", PayOSChecksumKey: "s"}, "payos", false},
		{"partial = off with a reason", config.Config{PayOSClientID: "c", PayOSAPIKey: "k"}, "", true},
		{"fake on localhost", config.Config{PayOSFake: true, FrontendOrigin: "http://localhost:3000"}, "fake", false},
		{"fake refused on a public origin", config.Config{PayOSFake: true, FrontendOrigin: "https://speakup.example"}, "", true},
		{"fake refused on a lookalike host", config.Config{PayOSFake: true, FrontendOrigin: "http://localhost.evil.example"}, "", true},
	}
	for _, tc := range cases {
		p, err := paymentProvider(&tc.cfg)
		if (err != nil) != tc.wantErr {
			t.Errorf("%s: err %v", tc.name, err)
		}
		got := ""
		switch p.(type) {
		case *service.PayOS:
			got = "payos"
		case *service.FakeProvider:
			got = "fake"
		}
		if got != tc.want {
			t.Errorf("%s: got %q want %q", tc.name, got, tc.want)
		}
	}
	if o := paymentOptions(&config.Config{PayOSPollSeconds: 1}); o.PollEvery.Seconds() != 5 {
		t.Errorf("poll below 2 s must keep the default, got %s", o.PollEvery)
	}
}
