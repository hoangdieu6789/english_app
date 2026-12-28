package main

import (
	"errors"
	"strings"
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
		if !localOrigin(cfg.FrontendOrigin) {
			return nil, errors.New("PAYOS_FAKE=1 is only allowed with a localhost FRONTEND_ORIGIN")
		}
		f := service.NewFakeProvider("fake-checksum-key")
		// Its checkout links (pay.payos.vn/web/fake…) do not open a real page; use the QR or
		// just wait: every link is marked paid after 20 s.
		f.AutoPayAfter = 20 * time.Second
		return f, nil
	case p.Enabled():
		return service.NewPayOS(p), nil
	case p.Partial():
		return nil, errors.New("set all of PAYOS_CLIENT_ID, PAYOS_API_KEY and PAYOS_CHECKSUM_KEY (or none)")
	}
	return nil, nil
}

func localOrigin(o string) bool {
	return strings.HasPrefix(o, "http://localhost:") || o == "http://localhost" ||
		strings.HasPrefix(o, "http://127.0.0.1:") || o == "http://127.0.0.1"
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
