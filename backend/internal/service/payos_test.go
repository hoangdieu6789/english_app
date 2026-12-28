package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// payOS docs sample (https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature):
// the checksum key and webhook data of the PHP example. The PHP example's signature
// (412e915d…) is what the documented algorithm gives; the OpenAPI sample on the same page
// shows 8d8640d8… for the same data, which this key does not produce (it was signed with
// another key), so it is not used as a vector.
const payOSDocKey = "1a54716c8f0efb2744fb28b6e38b25da7f67a925d98bc1c18bd8faaecadd7675"

const payOSDocData = `{"orderCode":123,"amount":3000,"description":"VQRIO123","accountNumber":"12345678","reference":"TF230204212323","transactionDateTime":"2023-02-04 18:25:00","currency":"VND","paymentLinkId":"124c33293c43417ab7879e14c8d9eb18","code":"00","desc":"Thành công","counterAccountBankId":"","counterAccountBankName":"","counterAccountName":"","counterAccountNumber":"","virtualAccountName":"","virtualAccountNumber":""}`

const payOSDocSignature = "412e915d2871504ed31be63c8f62a149a4410d34c4c42affc9006ef9917eaa03"

func TestPayOSSignatureDocVector(t *testing.T) {
	s, err := PayOSSignatureData(json.RawMessage(payOSDocData))
	if err != nil {
		t.Fatal(err)
	}
	want := "accountNumber=12345678&amount=3000&code=00&counterAccountBankId=&counterAccountBankName=&counterAccountName=&counterAccountNumber=" +
		"&currency=VND&desc=Thành công&description=VQRIO123&orderCode=123&paymentLinkId=124c33293c43417ab7879e14c8d9eb18" +
		"&reference=TF230204212323&transactionDateTime=2023-02-04 18:25:00&virtualAccountName=&virtualAccountNumber="
	if s != want {
		t.Fatalf("signature data:\n got %s\nwant %s", s, want)
	}
	sig, _ := PayOSSign(payOSDocKey, json.RawMessage(payOSDocData))
	if sig != payOSDocSignature {
		t.Fatalf("signature = %s, want the docs' %s", sig, payOSDocSignature)
	}
	if !PayOSVerify(payOSDocKey, json.RawMessage(payOSDocData), payOSDocSignature) ||
		!PayOSVerify(payOSDocKey, json.RawMessage(payOSDocData), strings.ToUpper(payOSDocSignature)) {
		t.Fatal("docs signature not verified")
	}
	tampered := strings.Replace(payOSDocData, `"amount":3000`, `"amount":300000`, 1)
	for name, ok := range map[string]bool{
		"tampered amount": PayOSVerify(payOSDocKey, json.RawMessage(tampered), payOSDocSignature),
		"other key":       PayOSVerify("another-key", json.RawMessage(payOSDocData), payOSDocSignature),
		"empty key":       PayOSVerify("", json.RawMessage(payOSDocData), payOSDocSignature),
		"empty signature": PayOSVerify(payOSDocKey, json.RawMessage(payOSDocData), ""),
		"not hex":         PayOSVerify(payOSDocKey, json.RawMessage(payOSDocData), "zz"+payOSDocSignature[2:]),
		"OpenAPI sample":  PayOSVerify(payOSDocKey, json.RawMessage(payOSDocData), "8d8640d802576397a1ce45ebda7f835055768ac7ad2e0bfb77f9b8f12cca4c7f"),
	} {
		if ok {
			t.Errorf("%s: verified", name)
		}
	}
}

// Values that are not plain strings: null and "null"/"undefined" → "", numbers as written,
// booleans true/false, arrays/objects as JSON with sorted keys and no HTML escaping.
func TestPayOSSignatureDataValueRules(t *testing.T) {
	s, err := PayOSSignatureData(json.RawMessage(`{"z":"undefined","b":true,"a":null,"c":[{"y":1,"x":"é<>"}],"d":"null","n":1.50,"e":false}`))
	if err != nil {
		t.Fatal(err)
	}
	want := `a=&b=true&c=[{"x":"é<>","y":1}]&d=&e=false&n=1.50&z=`
	if s != want {
		t.Fatalf("got %s want %s", s, want)
	}
	if _, err := PayOSSignatureData(json.RawMessage(`[1,2]`)); err == nil {
		t.Fatal("an array is not a data object")
	}
}

// Create link signature: "amount=…&cancelUrl=…&description=…&orderCode=…&returnUrl=…".
func TestPayOSSignCreate(t *testing.T) {
	const key = "test-checksum-key"
	data := "amount=149000&cancelUrl=https://app.example/upgrade/orders/x?cancel=1&description=SPKAB2CD3&orderCode=123456789012&returnUrl=https://app.example/upgrade/orders/x"
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte(data))
	want := hex.EncodeToString(m.Sum(nil))
	got := PayOSSignCreate(key, 149000, "https://app.example/upgrade/orders/x?cancel=1", "SPKAB2CD3", 123456789012, "https://app.example/upgrade/orders/x")
	if got != want {
		t.Fatalf("got %s want %s", got, want)
	}
}

// signedEnvelope is a payOS API answer with data signed by key.
func signedEnvelope(t *testing.T, key string, data any) []byte {
	t.Helper()
	raw, _ := json.Marshal(data)
	sig, err := PayOSSign(key, raw)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]any{"code": "00", "desc": "success", "data": json.RawMessage(raw), "signature": sig})
	return b
}

func TestPayOSClient(t *testing.T) {
	const key = "client-checksum"
	var gotCreate map[string]any
	var answerBadSig, answer500, answerReject, answerUnsigned, answerOtherCode bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-client-id") != "cid" || r.Header.Get("x-api-key") != "akey" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"code":"401","desc":"Unauthorized"}`))
			return
		}
		switch {
		case answer500:
			w.WriteHeader(http.StatusBadGateway)
			return
		case answerReject:
			_, _ = w.Write([]byte(`{"code":"231","desc":"Đơn thanh toán đã tồn tại","data":null,"signature":null}`))
			return
		case answerUnsigned:
			// A well-formed success answer with no signature at all.
			_, _ = w.Write([]byte(`{"code":"00","desc":"success","data":{"id":"plink1","orderCode":123456789012,"amount":149000,"amountPaid":149000,"status":"PAID","transactions":[]}}`))
			return
		case answerOtherCode:
			_, _ = w.Write(signedEnvelope(t, key, map[string]any{"id": "plinkX", "orderCode": 999999999999, "amount": 149000, "amountPaid": 149000, "status": "PAID", "transactions": []any{}}))
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v2/payment-requests":
			body, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(body, &gotCreate)
			data := map[string]any{"bin": "970422", "accountNumber": "VQRQABC1234", "accountName": "NGUYEN VAN A", "amount": 149000,
				"description": "SPKAB2CD3", "orderCode": 123456789012, "currency": "VND", "paymentLinkId": "plink1", "status": "PENDING",
				"checkoutUrl": "https://pay.payos.vn/web/plink1", "qrCode": "000201010212"}
			b := signedEnvelope(t, key, data)
			if answerBadSig {
				b = signedEnvelope(t, "wrong-key", data)
			}
			_, _ = w.Write(b)
		case r.Method == http.MethodGet && r.URL.Path == "/v2/payment-requests/123456789012":
			_, _ = w.Write(signedEnvelope(t, key, map[string]any{"id": "plink1", "orderCode": 123456789012, "amount": 149000, "amountPaid": 149000,
				"amountRemaining": 0, "status": "PAID", "createdAt": "2027-03-10T19:00:00+07:00", "canceledAt": nil, "cancellationReason": nil,
				"transactions": []map[string]any{{"reference": "FT123", "amount": 149000, "accountNumber": "VQRQABC1234", "description": "SPKAB2CD3",
					"transactionDateTime": "2027-03-10 19:01:00", "virtualAccountName": nil, "virtualAccountNumber": nil, "counterAccountBankId": "970436",
					"counterAccountBankName": nil, "counterAccountName": "TRAN THI B", "counterAccountNumber": "0011223344556789"}}}))
		case r.Method == http.MethodPost && r.URL.Path == "/v2/payment-requests/123456789012/cancel":
			_, _ = w.Write(signedEnvelope(t, key, map[string]any{"id": "plink1", "orderCode": 123456789012, "status": "CANCELLED", "amount": 149000}))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	p := NewPayOS(PayOSConfig{ClientID: "cid", APIKey: "akey", ChecksumKey: key, BaseURL: srv.URL + "/"})
	ctx := context.Background()
	req := LinkRequest{OrderCode: 123456789012, Amount: 149000, Description: "SPKAB2CD3", ReturnURL: "https://app/r", CancelURL: "https://app/c",
		Items: []LinkItem{{Name: "SpeakUp Premium 1 thang", Quantity: 1, Price: 149000}}, ExpiresAt: time.Unix(1800000000, 0)}
	link, err := p.CreateLink(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	if link.CheckoutURL != "https://pay.payos.vn/web/plink1" || link.PaymentLinkID != "plink1" || link.PayTo.AccountNumber != "VQRQABC1234" || link.PayTo.BIN != "970422" {
		t.Fatalf("link = %+v", link)
	}
	if gotCreate["signature"] != PayOSSignCreate(key, 149000, "https://app/c", "SPKAB2CD3", 123456789012, "https://app/r") ||
		gotCreate["expiredAt"].(float64) != 1800000000 || gotCreate["description"] != "SPKAB2CD3" || gotCreate["items"] == nil {
		t.Fatalf("create body = %v", gotCreate)
	}
	st, err := p.GetStatus(ctx, 123456789012)
	if err != nil {
		t.Fatal(err)
	}
	if st.Status != PayOSPaid || st.AmountPaid != 149000 || len(st.Transactions) != 1 || st.Transactions[0].Reference != "FT123" ||
		st.Transactions[0].CounterAccountLast4 != "6789" || st.Transactions[0].CounterBank != "970436" {
		t.Fatalf("status = %+v", st)
	}
	if err := p.Cancel(ctx, 123456789012, "test"); err != nil {
		t.Fatal(err)
	}
	// An answer whose signature does not match is not trusted.
	answerBadSig = true
	if _, err := p.CreateLink(ctx, req); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("bad answer signature: %v", err)
	}
	answerBadSig, answer500 = false, true
	if _, err := p.GetStatus(ctx, 123456789012); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("502: %v", err)
	}
	answer500, answerReject = false, true
	if _, err := p.CreateLink(ctx, req); !errors.Is(err, ErrProviderRejected) {
		t.Fatalf("code 231: %v", err)
	}
	// An unsigned answer is not trusted either (the official SDKs reject it too).
	answerReject, answerUnsigned = false, true
	if _, err := p.GetStatus(ctx, 123456789012); !errors.Is(err, ErrProviderUnavailable) || !strings.Contains(err.Error(), "not signed") {
		t.Fatalf("unsigned answer: %v", err)
	}
	// A signed answer about another orderCode is refused.
	answerUnsigned, answerOtherCode = false, true
	if _, err := p.GetStatus(ctx, 123456789012); !errors.Is(err, ErrProviderUnavailable) || !strings.Contains(err.Error(), "999999999999") {
		t.Fatalf("other orderCode: %v", err)
	}
	answerOtherCode = false
	// Wrong API key: rejected (401), not "unavailable".
	bad := NewPayOS(PayOSConfig{ClientID: "cid", APIKey: "nope", ChecksumKey: key, BaseURL: srv.URL})
	if _, err := bad.GetStatus(ctx, 123456789012); !errors.Is(err, ErrProviderRejected) {
		t.Fatalf("401: %v", err)
	}
	// A description over our limit (9: payOS's limit for accounts not linked through payOS;
	// 25 otherwise) is refused before any call.
	long := req
	long.Description = strings.Repeat("x", PayOSDescriptionMax+1)
	if _, err := p.CreateLink(ctx, long); !errors.Is(err, ErrProviderRejected) {
		t.Fatalf("long description: %v", err)
	}
	// Provider down.
	srv.Close()
	if _, err := p.GetStatus(ctx, 123456789012); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("down: %v", err)
	}
}

func TestPayOSParseWebhook(t *testing.T) {
	const key = "hook-key"
	body := WebhookBody(key, 123456789012, 149000, "FT999", true)
	ev, err := parsePayOSWebhook(key, body)
	if err != nil {
		t.Fatal(err)
	}
	if !ev.SignatureOK || !ev.Success || ev.OrderCode != 123456789012 || ev.Amount != 149000 || ev.Reference != "FT999" || ev.Txn.CounterAccountLast4 != "6789" {
		t.Fatalf("event = %+v", ev)
	}
	if strings.Contains(string(ev.Payload), "0011223344556789") || !strings.Contains(string(ev.Payload), `"****6789"`) {
		t.Fatalf("payload not masked: %s", ev.Payload)
	}
	// The docs sample body verifies with the docs key.
	doc := []byte(`{"code":"00","desc":"success","success":true,"data":` + payOSDocData + `,"signature":"` + payOSDocSignature + `"}`)
	if ev, err := parsePayOSWebhook(payOSDocKey, doc); err != nil || !ev.SignatureOK || !ev.Success || ev.OrderCode != 123 {
		t.Fatalf("docs sample: %+v %v", ev, err)
	}
	// Wrong key / changed amount: SignatureOK false.
	if ev, _ := parsePayOSWebhook("other", body); ev == nil || ev.SignatureOK {
		t.Fatal("wrong key verified")
	}
	changed := []byte(strings.Replace(string(body), `"amount":149000`, `"amount":1000`, 1))
	if ev, _ := parsePayOSWebhook(key, changed); ev == nil || ev.SignatureOK {
		t.Fatal("changed amount verified")
	}
	// Not successful: code 01.
	if ev, _ := parsePayOSWebhook(key, WebhookBody(key, 1, 1000, "R1", false)); ev == nil || !ev.SignatureOK || ev.Success {
		t.Fatalf("not success: %+v", ev)
	}
	for _, b := range []string{``, `not json`, `{"data":[]}`, `{"code":"00"}`} {
		if _, err := parsePayOSWebhook(key, []byte(b)); !errors.Is(err, ErrWebhookInvalid) {
			t.Errorf("%q: %v", b, err)
		}
	}
}

func TestReminderKind(t *testing.T) {
	end := time.Date(2027, 4, 10, 12, 0, 0, 0, time.UTC)
	grace := 3 * 24 * time.Hour
	h := time.Hour
	cases := []struct {
		before time.Duration // now = end - before
		want   string
	}{
		{8 * 24 * h, ""}, {7*24*h + h, ""}, {7 * 24 * h, ReminderT7}, {6*24*h + h, ReminderT7}, {6 * 24 * h, ""},
		{4 * 24 * h, ""}, {3 * 24 * h, ReminderT3}, {2*24*h + h, ReminderT3},
		{2 * 24 * h, ReminderT1}, {25 * h, ReminderT1}, {24 * h, ReminderLastDay}, {h, ReminderLastDay},
		{0, ""}, {-24 * h, ""}, {-47 * h, ""}, {-48 * h, ReminderGrace}, {-71 * h, ReminderGrace}, {-72 * h, ""}, {-100 * h, ""},
	}
	for _, c := range cases {
		if got := ReminderKind(end, grace, end.Add(-c.before)); got != c.want {
			t.Errorf("%s before the end: got %q want %q", c.before, got, c.want)
		}
	}
	if got := ReminderKind(end, 0, end.Add(time.Hour)); got != "" {
		t.Errorf("no grace: %q", got)
	}
}

func TestReminderMail(t *testing.T) {
	end := time.Date(2027, 4, 10, 5, 30, 0, 0, time.UTC) // 12:30 in Vietnam
	ft := MailFooter{Email: "lan@example.com", Sender: "SpeakUp <no-reply@speakup.example>", UnsubscribeURL: "https://speakup.example/unsubscribe?u=x&t=y"}
	for _, kind := range []string{ReminderT7, ReminderT3, ReminderT1, ReminderLastDay, ReminderGrace} {
		subj, body := ReminderMail("vi", kind, end, end.Add(72*time.Hour), "https://speakup.example", ft)
		if !strings.HasPrefix(subj, "SpeakUp: ") || !strings.Contains(body, "https://speakup.example/upgrade") || !strings.Contains(body, "12:30 ngày 10/04/2027") ||
			!strings.Contains(body, ft.UnsubscribeURL) || !strings.Contains(body, "Người gửi: "+ft.Sender) || !strings.Contains(body, ft.Email) {
			t.Errorf("vi %s: %q\n%s", kind, subj, body)
		}
		subj, body = ReminderMail("en", kind, end, end.Add(72*time.Hour), "https://speakup.example", ft)
		if !strings.Contains(body, "https://speakup.example/upgrade") || !strings.Contains(body, "12:30 on 10 Apr 2027") || strings.ContainsAny(subj, "ạảấ") ||
			!strings.Contains(body, "Stop these renewal reminders: "+ft.UnsubscribeURL) || !strings.Contains(body, "Sent by: "+ft.Sender) {
			t.Errorf("en %s: %q\n%s", kind, subj, body)
		}
	}
	_, body := ReminderMail("vi", ReminderGrace, end, end.Add(72*time.Hour), "https://x", MailFooter{})
	if !strings.Contains(body, "12:30 ngày 13/04/2027") {
		t.Errorf("grace end missing: %s", body)
	}
	// Another language: English.
	if s, _ := ReminderMail("ja", ReminderT3, end, end, "https://x", MailFooter{}); s != "SpeakUp: Your Premium ends in 3 days" {
		t.Errorf("fallback: %q", s)
	}
}

func TestUnsubscribeToken(t *testing.T) {
	r := NewReminderService(nil, nil, false, "https://app.example")
	uid := uuid.MustParse("6f1c0f9e-1111-4222-8333-944445555666")
	if r.unsubscribeURL(uid) != "" {
		t.Fatal("no key: no link")
	}
	r.UseOptOut([]byte("a-long-enough-jwt-secret-for-tests-0123456789"), "")
	tok := r.UnsubscribeToken(uid)
	if len(tok) != 24 || r.UnsubscribeToken(uid) != tok {
		t.Fatalf("token %q", tok)
	}
	other := NewReminderService(nil, nil, false, "https://app.example")
	other.UseOptOut([]byte("another-secret-another-secret-another-secret"), "")
	if other.UnsubscribeToken(uid) == tok {
		t.Fatal("token does not depend on the secret")
	}
	if u := r.unsubscribeURL(uid); u != "https://app.example/unsubscribe?u="+uid.String()+"&t="+tok {
		t.Fatalf("url %s", u)
	}
	for _, bad := range []string{"", tok[:23], tok + "x", other.UnsubscribeToken(uid), r.UnsubscribeToken(uuid.New())} {
		if err := r.Unsubscribe(context.Background(), uid, bad); !errors.Is(err, ErrBadUnsubscribe) {
			t.Errorf("%q: %v", bad, err)
		}
	}
}
