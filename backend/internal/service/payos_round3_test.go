package service

// SUB-001 P3 round-3: payOS integers written as integral decimals (149000.0, 1.49e5) are read
// like SDK v2.0.2 reads them (float64): accepted, signed as "149000", fractions refused.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPayOSIntValue(t *testing.T) {
	for in, want := range map[string]int64{"149000": 149000, "149000.0": 149000, "1.49e5": 149000, "123456789012.00": 123456789012, "-3": -3} {
		if got, ok := payOSIntValue(json.Number(in)); !ok || got != want {
			t.Errorf("%s = %d %v", in, got, ok)
		}
	}
	for _, in := range []string{"1.5", "9007199254740993", "9007199254740992.0", "1e400", "abc"} {
		if _, ok := payOSIntValue(json.Number(in)); ok {
			t.Errorf("%s accepted", in)
		}
	}
	if payOSNumberText("149000.0") != "149000" || payOSNumberText("1.50") != "1.5" || payOSNumberText("12") != "12" {
		t.Error("number text")
	}
}

// A webhook whose orderCode and amount are integral decimals, signed by payOS over the
// integers (JavaScript writes 149000.0 as 149000), verifies and pays the right amount.
func TestPayOSWebhookIntegralDecimals(t *testing.T) {
	const key = "dec-key"
	body := WebhookBody(key, 123456789012, 149000, "FT-DEC", true)
	dec := strings.Replace(strings.Replace(string(body), `"amount":149000`, `"amount":149000.0`, 1), `"orderCode":123456789012`, `"orderCode":123456789012.0`, 1)
	if dec == string(body) || !strings.Contains(dec, "149000.0") {
		t.Fatal("setup")
	}
	ev, err := parsePayOSWebhook(key, []byte(dec))
	if err != nil || !ev.SignatureOK || ev.Amount != 149000 || ev.OrderCode != 123456789012 || ev.Txn.Amount != 149000 {
		t.Fatalf("decimal webhook: %+v %v", ev, err)
	}
	// A fraction is still refused.
	frac := strings.Replace(string(body), `"amount":149000`, `"amount":149000.5`, 1)
	if _, err := parsePayOSWebhook(key, []byte(frac)); err == nil {
		t.Fatal("a fractional amount passed")
	}
}

// A status answer with decimal amounts (top level and in transactions) verifies and is read.
func TestPayOSStatusIntegralDecimals(t *testing.T) {
	const key = "dec-status-key"
	ints := `{"id":"pl1","orderCode":123456789012,"amount":149000,"amountPaid":149000,"status":"PAID","transactions":[{"reference":"FT1","amount":149000,"description":"SPKAB2CD3"}]}`
	sig, _ := PayOSSign(key, json.RawMessage(ints))
	decs := strings.ReplaceAll(ints, "149000", "149000.0")
	decs = strings.Replace(decs, "123456789012", "1.23456789012e11", 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"code":"00","desc":"success","data":` + decs + `,"signature":"` + sig + `"}`))
	}))
	defer srv.Close()
	p := NewPayOS(PayOSConfig{ClientID: "cid", APIKey: "akey", ChecksumKey: key, BaseURL: srv.URL})
	st, err := p.GetStatus(context.Background(), 123456789012)
	if err != nil || st.AmountPaid != 149000 || st.Amount != 149000 || len(st.Transactions) != 1 || st.Transactions[0].Amount != 149000 {
		t.Fatalf("decimal status: %+v %v", st, err)
	}
}
