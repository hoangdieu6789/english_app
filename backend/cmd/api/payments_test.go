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
		{"fake on 127.0.0.1", config.Config{PayOSFake: true, FrontendOrigin: "http://127.0.0.1:3000"}, "fake", false},
		{"fake refused with real keys", config.Config{PayOSFake: true, FrontendOrigin: "http://localhost:3000", PayOSClientID: "c", PayOSAPIKey: "k", PayOSChecksumKey: "s"}, "", true},
		{"fake refused with one real key", config.Config{PayOSFake: true, FrontendOrigin: "http://localhost:3000", PayOSChecksumKey: "s"}, "", true},
		{"https base URL", config.Config{PayOSClientID: "c", PayOSAPIKey: "k", PayOSChecksumKey: "s", PayOSBaseURL: "https://api-merchant.payos.vn"}, "payos", false},
		{"http base URL refused", config.Config{PayOSClientID: "c", PayOSAPIKey: "k", PayOSChecksumKey: "s", PayOSBaseURL: "http://api-merchant.payos.vn"}, "", true},
		{"http loopback base URL", config.Config{PayOSClientID: "c", PayOSAPIKey: "k", PayOSChecksumKey: "s", PayOSBaseURL: "http://127.0.0.1:8099"}, "payos", false},
		{"garbage base URL refused", config.Config{PayOSClientID: "c", PayOSAPIKey: "k", PayOSChecksumKey: "s", PayOSBaseURL: "ftp://x"}, "", true},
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
