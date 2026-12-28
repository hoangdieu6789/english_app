package main

import (
	"errors"
	"net"
	"net/url"
	"time"

	"englishapp/backend/internal/service"
	"englishapp/backend/pkg/config"
)

// paymentProvider picks the payOS provider from the config (SUB-001 P3): the real client when
// the three PAYOS_* keys are set, the in-memory fake for local development (PAYOS_FAKE=1 with
// a localhost FRONTEND_ORIGIN), else nil (payOS off). A non-nil error explains why payOS is
// off when it was asked for (the API still starts; manual VietQR stays).
func paymentProvider(cfg *config.Config) (service.PaymentProvider, error) {
	p := service.PayOSConfig{ClientID: cfg.PayOSClientID, APIKey: cfg.PayOSAPIKey, ChecksumKey: cfg.PayOSChecksumKey, BaseURL: cfg.PayOSBaseURL}
	switch {
	case cfg.PayOSFake:
		if p.Enabled() || p.Partial() {
			return nil, errors.New("PAYOS_FAKE=1 is refused while real PAYOS_* keys are set")
		}
		if !loopbackURL(cfg.FrontendOrigin) {
			return nil, errors.New("PAYOS_FAKE=1 is only allowed with a loopback FRONTEND_ORIGIN (http://localhost, 127.0.0.1, [::1])")
		}
		f := service.NewFakeProvider("fake-checksum-key")
		// Its checkout links (pay.payos.vn/web/fake…) do not open a real page; use the QR or
		// just wait: every link is marked paid after 20 s.
		f.AutoPayAfter = 20 * time.Second
		return f, nil
	case p.Enabled():
		if p.BaseURL != "" {
			u, err := url.Parse(p.BaseURL)
			if err != nil || u.Host == "" || (u.Scheme != "https" && !(u.Scheme == "http" && loopbackURL(p.BaseURL))) {
				return nil, errors.New("PAYOS_BASE_URL must be an https URL (http only for a loopback test server)")
			}
		}
		return service.NewPayOS(p), nil
	case p.Partial():
		return nil, errors.New("set all of PAYOS_CLIENT_ID, PAYOS_API_KEY and PAYOS_CHECKSUM_KEY (or none)")
	}
	return nil, nil
}

// loopbackURL: an http(s) URL whose host is localhost or a loopback IP (parsed, so
// "localhost.evil.example" does not count).
func loopbackURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return false
	}
	h := u.Hostname()
	if h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// paymentOptions are the payOS flow settings from the config.
func paymentOptions(cfg *config.Config) service.PaymentOptions {
	o := service.DefaultPaymentOptions()
	o.FrontendOrigin = cfg.FrontendOrigin
	if cfg.PayOSPollSeconds >= 2 && cfg.PayOSPollSeconds <= 60 {
		o.PollEvery = time.Duration(cfg.PayOSPollSeconds) * time.Second
	}
	return o
}
