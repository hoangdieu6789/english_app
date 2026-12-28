package service

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// PaymentProvider is a payment link provider (SUB-001 P3: payOS; a fake one for tests and
// local dev). Polling-first: GetStatus is the primary path, the webhook only makes it faster.
type PaymentProvider interface {
	Name() string
	// CreateLink makes a payment link for one order.
	CreateLink(ctx context.Context, req LinkRequest) (*PaymentLink, error)
	// GetStatus reads the link of orderCode (status, amount paid, the bank transactions).
	GetStatus(ctx context.Context, orderCode int64) (*ProviderStatus, error)
	// Cancel closes an unpaid link.
	Cancel(ctx context.Context, orderCode int64, reason string) error
	// ParseWebhook checks the signature of a webhook body and reads it. A body that is not
	// a payOS webhook returns an error; a wrong signature returns the event with
	// SignatureOK false (the caller stores it and answers 401).
	ParseWebhook(body []byte) (*WebhookEvent, error)
}

// Errors of the providers.
var (
	// ErrProviderUnavailable: the provider did not answer, answered 5xx/429, or the answer
	// could not be read or trusted. The order stays as it is; a later poll retries.
	ErrProviderUnavailable = errors.New("payment provider unavailable")
	// ErrProviderRejected: the provider answered with an error code (bad request, unknown
	// order code, duplicate order code …).
	ErrProviderRejected = errors.New("payment provider refused the request")
	// ErrWebhookInvalid: the body is not a webhook of this provider.
	ErrWebhookInvalid = errors.New("invalid webhook body")
)

// payOS link statuses (payos-lib-golang PaymentLinkStatus).
const (
	PayOSPending    = "PENDING"
	PayOSProcessing = "PROCESSING"
	PayOSPaid       = "PAID"
	PayOSUnderpaid  = "UNDERPAID"
	PayOSCancelled  = "CANCELLED"
	PayOSExpired    = "EXPIRED"
	PayOSFailed     = "FAILED"
)

// PayOSDescriptionMax: payOS limits the description to 25 characters, and to 9 for a bank
// account not linked through payOS (docs: POST /v2/payment-requests). Our SPKxxxxxx order code
// is exactly 9, so it fits both and is also the transfer memo.
const PayOSDescriptionMax = 9

// LinkItem is one line of the payment link.
type LinkItem struct {
	Name     string `json:"name"`
	Quantity int    `json:"quantity"`
	Price    int64  `json:"price"`
}

// LinkRequest is what CreateLink needs.
type LinkRequest struct {
	OrderCode   int64
	Amount      int64
	Description string
	ReturnURL   string
	CancelURL   string
	Items       []LinkItem
	ExpiresAt   time.Time
}

// PayTo is the account the learner transfers to (shown with a QR image).
type PayTo struct {
	BIN           string `json:"bin"`
	AccountNumber string `json:"accountNumber"`
	AccountName   string `json:"accountName"`
	Amount        int64  `json:"amount"`
	Description   string `json:"description"`
}

// PaymentLink is the provider's answer to CreateLink.
type PaymentLink struct {
	PaymentLinkID string
	CheckoutURL   string
	QRCode        string // the VietQR (EMVCo) payload string
	Status        string
	PayTo         PayTo
}

// ProviderTxn is one bank transaction of a link.
type ProviderTxn struct {
	Reference           string
	Amount              int64
	TransactionDateTime string
	CounterAccountName  string
	CounterAccountLast4 string
	CounterBank         string
}

// ProviderStatus is the provider's view of a link.
type ProviderStatus struct {
	PaymentLinkID string
	OrderCode     int64
	Status        string
	Amount        int64
	AmountPaid    int64
	Transactions  []ProviderTxn
}

// WebhookEvent is one webhook call, read and checked.
type WebhookEvent struct {
	SignatureOK   bool
	Success       bool   // top-level success && data.code == "00"
	Code          string // data.code
	OrderCode     int64
	Amount        int64
	Reference     string
	PaymentLinkID string
	Txn           ProviderTxn
	// Payload is the body to store: the payer's account number masked (last 4).
	Payload []byte
}

// ---------- signatures (payOS docs: "Kiểm tra dữ liệu với signature") ----------

// PayOSSignCreate is the signature of POST /v2/payment-requests: HMAC-SHA256 with the
// checksum key over "amount=…&cancelUrl=…&description=…&orderCode=…&returnUrl=…" (keys in
// alphabetical order, values as they are), hex.
func PayOSSignCreate(checksumKey string, amount int64, cancelURL, description string, orderCode int64, returnURL string) string {
	data := "amount=" + strconv.FormatInt(amount, 10) + "&cancelUrl=" + cancelURL + "&description=" + description +
		"&orderCode=" + strconv.FormatInt(orderCode, 10) + "&returnUrl=" + returnURL
	return hmacHex(checksumKey, data)
}

// PayOSSignatureData is the string payOS signs for a data object (webhook data, API answers):
// keys sorted alphabetically, "key=value" joined with "&"; null (and the strings "null" /
// "undefined") → ""; numbers as written; true/false; arrays and objects as JSON with sorted
// keys. Values are not URL-encoded (that variant is only for payouts).
func PayOSSignatureData(data json.RawMessage) (string, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var obj map[string]any
	if err := dec.Decode(&obj); err != nil {
		return "", err
	}
	if obj == nil {
		return "", errors.New("data is not an object")
	}
	keys := make([]string, 0, len(obj))
	for k := range obj {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		var v string
		switch x := obj[k].(type) {
		case nil:
			v = ""
		case string:
			if x != "null" && x != "undefined" {
				v = x
			}
		case json.Number:
			v = x.String()
		case bool:
			v = strconv.FormatBool(x)
		default: // arrays and objects: JSON (Go sorts map keys), no HTML escaping
			var buf bytes.Buffer
			enc := json.NewEncoder(&buf)
			enc.SetEscapeHTML(false)
			if err := enc.Encode(x); err != nil {
				return "", err
			}
			v = strings.TrimRight(buf.String(), "\n")
		}
		parts = append(parts, k+"="+v)
	}
	return strings.Join(parts, "&"), nil
}

// PayOSSign signs a data object (see PayOSSignatureData).
func PayOSSign(checksumKey string, data json.RawMessage) (string, error) {
	s, err := PayOSSignatureData(data)
	if err != nil {
		return "", err
	}
	return hmacHex(checksumKey, s), nil
}

// PayOSVerify checks a hex signature of a data object in constant time.
func PayOSVerify(checksumKey string, data json.RawMessage, signature string) bool {
	if checksumKey == "" || signature == "" {
		return false
	}
	want, err := PayOSSign(checksumKey, data)
	if err != nil {
		return false
	}
	got, err := hex.DecodeString(strings.ToLower(strings.TrimSpace(signature)))
	if err != nil {
		return false
	}
	w, _ := hex.DecodeString(want)
	return hmac.Equal(got, w)
}

func hmacHex(key, data string) string {
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte(data))
	return hex.EncodeToString(m.Sum(nil))
}

// ---------- payOS client ----------

// PayOSConfig: env PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY (all three, or payOS is
// off), PAYOS_BASE_URL (default the production API).
type PayOSConfig struct {
	ClientID, APIKey, ChecksumKey string
	BaseURL                       string
}

// PayOSDefaultBaseURL is the payOS merchant API.
const PayOSDefaultBaseURL = "https://api-merchant.payos.vn"

// Enabled reports whether every key is set.
func (c PayOSConfig) Enabled() bool { return c.ClientID != "" && c.APIKey != "" && c.ChecksumKey != "" }

// Partial reports some but not all keys set (a configuration mistake: payOS stays off).
func (c PayOSConfig) Partial() bool {
	return !c.Enabled() && (c.ClientID != "" || c.APIKey != "" || c.ChecksumKey != "")
}

// PayOS is the payOS merchant API client (https://payos.vn/docs/api/).
type PayOS struct {
	cfg  PayOSConfig
	http *http.Client
}

// NewPayOS returns the client (10 s per call).
func NewPayOS(cfg PayOSConfig) *PayOS {
	if cfg.BaseURL == "" {
		cfg.BaseURL = PayOSDefaultBaseURL
	}
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	return &PayOS{cfg: cfg, http: &http.Client{Timeout: 10 * time.Second}}
}

// Name is "payos".
func (p *PayOS) Name() string { return ProviderPayOS }

// ProviderPayOS is the provider name stored on orders.
const ProviderPayOS = "payos"

type payOSEnvelope struct {
	Code      string          `json:"code"`
	Desc      string          `json:"desc"`
	Data      json.RawMessage `json:"data"`
	Signature string          `json:"signature"`
}

// call does one API request and returns the verified data object.
func (p *PayOS) call(ctx context.Context, method, path string, body any) (json.RawMessage, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.cfg.BaseURL+path, rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("x-client-id", p.cfg.ClientID)
	req.Header.Set("x-api-key", p.cfg.APIKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := p.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %s %s: %v", ErrProviderUnavailable, method, path, redactURLError(err))
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("%w: read answer: %v", ErrProviderUnavailable, err)
	}
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
		return nil, fmt.Errorf("%w: %s %s: HTTP %d", ErrProviderUnavailable, method, path, resp.StatusCode)
	}
	var env payOSEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("%w: %s %s: HTTP %d, answer is not JSON", ErrProviderUnavailable, method, path, resp.StatusCode)
	}
	if resp.StatusCode != http.StatusOK || env.Code != "00" {
		return nil, fmt.Errorf("%w: %s %s: HTTP %d code %q %s", ErrProviderRejected, method, path, resp.StatusCode, env.Code, clipUTF8(env.Desc, 120))
	}
	if len(env.Data) == 0 || string(env.Data) == "null" {
		return nil, fmt.Errorf("%w: %s %s: empty data", ErrProviderUnavailable, method, path)
	}
	// payOS signs the data of its answers with the checksum key (the official SDKs verify every
	// answer). A missing or wrong signature is not trusted: the order stays pending and the
	// error shows to admins.
	if env.Signature == "" {
		return nil, fmt.Errorf("%w: %s %s: answer is not signed", ErrProviderUnavailable, method, path)
	}
	if !PayOSVerify(p.cfg.ChecksumKey, env.Data, env.Signature) {
		return nil, fmt.Errorf("%w: %s %s: answer signature does not match", ErrProviderUnavailable, method, path)
	}
	return env.Data, nil
}

// redactURLError drops the URL detail of a transport error (it holds no secret, but keep the
// message short and stable).
func redactURLError(err error) string {
	msg := err.Error()
	if i := strings.LastIndex(msg, ": "); i >= 0 {
		msg = msg[i+2:]
	}
	return clipUTF8(msg, 120)
}

// clipUTF8 cuts s to at most n bytes on a rune boundary (stored in TEXT columns: valid UTF-8).
func clipUTF8(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

// CreateLink: POST /v2/payment-requests.
func (p *PayOS) CreateLink(ctx context.Context, r LinkRequest) (*PaymentLink, error) {
	if r.OrderCode <= 0 || r.Amount <= 0 || r.Description == "" || len(r.Description) > PayOSDescriptionMax || r.ReturnURL == "" || r.CancelURL == "" {
		return nil, fmt.Errorf("%w: invalid link request", ErrProviderRejected)
	}
	body := map[string]any{
		"orderCode":   r.OrderCode,
		"amount":      r.Amount,
		"description": r.Description,
		"returnUrl":   r.ReturnURL,
		"cancelUrl":   r.CancelURL,
		"signature":   PayOSSignCreate(p.cfg.ChecksumKey, r.Amount, r.CancelURL, r.Description, r.OrderCode, r.ReturnURL),
	}
	if len(r.Items) > 0 {
		body["items"] = r.Items
	}
	if !r.ExpiresAt.IsZero() {
		body["expiredAt"] = r.ExpiresAt.Unix()
	}
	data, err := p.call(ctx, http.MethodPost, "/v2/payment-requests", body)
	if err != nil {
		return nil, err
	}
	var d struct {
		Bin           string `json:"bin"`
		AccountNumber string `json:"accountNumber"`
		AccountName   string `json:"accountName"`
		Amount        int64  `json:"amount"`
		Description   string `json:"description"`
		OrderCode     int64  `json:"orderCode"`
		PaymentLinkID string `json:"paymentLinkId"`
		Status        string `json:"status"`
		CheckoutURL   string `json:"checkoutUrl"`
		QRCode        string `json:"qrCode"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return nil, fmt.Errorf("%w: create link: %v", ErrProviderUnavailable, err)
	}
	if d.OrderCode != r.OrderCode || d.Amount != r.Amount || d.CheckoutURL == "" {
		return nil, fmt.Errorf("%w: create link: the answer does not match the request", ErrProviderUnavailable)
	}
	return &PaymentLink{PaymentLinkID: d.PaymentLinkID, CheckoutURL: d.CheckoutURL, QRCode: d.QRCode, Status: d.Status,
		PayTo: PayTo{BIN: d.Bin, AccountNumber: d.AccountNumber, AccountName: d.AccountName, Amount: d.Amount, Description: d.Description}}, nil
}

type payOSTxn struct {
	Reference              string  `json:"reference"`
	Amount                 int64   `json:"amount"`
	TransactionDateTime    string  `json:"transactionDateTime"`
	CounterAccountBankName *string `json:"counterAccountBankName"`
	CounterAccountBankID   *string `json:"counterAccountBankId"`
	CounterAccountName     *string `json:"counterAccountName"`
	CounterAccountNumber   *string `json:"counterAccountNumber"`
}

func (t payOSTxn) toTxn() ProviderTxn {
	bank := deref(t.CounterAccountBankName)
	if bank == "" {
		bank = deref(t.CounterAccountBankID)
	}
	return ProviderTxn{Reference: t.Reference, Amount: t.Amount, TransactionDateTime: t.TransactionDateTime,
		CounterAccountName: clipUTF8(deref(t.CounterAccountName), 120), CounterAccountLast4: last4(deref(t.CounterAccountNumber)),
		CounterBank: clipUTF8(bank, 120)}
}

// last4 keeps the last 4 letters/digits of an account number.
func last4(s string) string {
	var b []rune
	for _, r := range s {
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			b = append(b, r)
		}
	}
	if len(b) > 4 {
		b = b[len(b)-4:]
	}
	return string(b)
}

// GetStatus: GET /v2/payment-requests/{orderCode}.
func (p *PayOS) GetStatus(ctx context.Context, orderCode int64) (*ProviderStatus, error) {
	data, err := p.call(ctx, http.MethodGet, "/v2/payment-requests/"+strconv.FormatInt(orderCode, 10), nil)
	if err != nil {
		return nil, err
	}
	st, err := parsePayOSLink(data)
	if err != nil {
		return nil, err
	}
	if st.OrderCode != orderCode {
		return nil, fmt.Errorf("%w: status answer is for orderCode %d, asked %d", ErrProviderUnavailable, st.OrderCode, orderCode)
	}
	return st, nil
}

func parsePayOSLink(data json.RawMessage) (*ProviderStatus, error) {
	var d struct {
		ID           string     `json:"id"`
		OrderCode    int64      `json:"orderCode"`
		Amount       int64      `json:"amount"`
		AmountPaid   int64      `json:"amountPaid"`
		Status       string     `json:"status"`
		Transactions []payOSTxn `json:"transactions"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return nil, fmt.Errorf("%w: payment link: %v", ErrProviderUnavailable, err)
	}
	st := &ProviderStatus{PaymentLinkID: d.ID, OrderCode: d.OrderCode, Status: d.Status, Amount: d.Amount, AmountPaid: d.AmountPaid}
	for _, t := range d.Transactions {
		st.Transactions = append(st.Transactions, t.toTxn())
	}
	return st, nil
}

// Cancel: POST /v2/payment-requests/{orderCode}/cancel.
func (p *PayOS) Cancel(ctx context.Context, orderCode int64, reason string) error {
	var body any
	if reason != "" {
		body = map[string]string{"cancellationReason": clipUTF8(reason, 100)}
	}
	_, err := p.call(ctx, http.MethodPost, "/v2/payment-requests/"+strconv.FormatInt(orderCode, 10)+"/cancel", body)
	return err
}

// ParseWebhook verifies and reads a payOS webhook body ({code, desc, success, data,
// signature}; the signature covers data).
func (p *PayOS) ParseWebhook(body []byte) (*WebhookEvent, error) {
	return parsePayOSWebhook(p.cfg.ChecksumKey, body)
}

func parsePayOSWebhook(checksumKey string, body []byte) (*WebhookEvent, error) {
	var env struct {
		Code      string          `json:"code"`
		Success   bool            `json:"success"`
		Data      json.RawMessage `json:"data"`
		Signature string          `json:"signature"`
	}
	if err := json.Unmarshal(body, &env); err != nil || len(env.Data) == 0 || env.Data[0] != '{' {
		return nil, ErrWebhookInvalid
	}
	ev := &WebhookEvent{SignatureOK: PayOSVerify(checksumKey, env.Data, env.Signature)}
	var d struct {
		payOSTxn
		OrderCode     int64  `json:"orderCode"`
		PaymentLinkID string `json:"paymentLinkId"`
		Code          string `json:"code"`
	}
	if err := json.Unmarshal(env.Data, &d); err != nil {
		return nil, ErrWebhookInvalid
	}
	ev.Code, ev.OrderCode, ev.Amount, ev.Reference, ev.PaymentLinkID = d.Code, d.OrderCode, d.Amount, clipUTF8(d.Reference, 100), d.PaymentLinkID
	ev.Success = env.Success && env.Code == "00" && d.Code == "00"
	ev.Txn = d.toTxn()
	ev.Txn.Reference = ev.Reference
	ev.Payload = maskWebhookPayload(body)
	return ev, nil
}

// maskWebhookPayload keeps the body but replaces the payer's account numbers with their last
// 4 characters (plan §7: no full bank data stored).
func maskWebhookPayload(body []byte) []byte {
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		return []byte(`{}`)
	}
	if d, ok := m["data"].(map[string]any); ok {
		for _, k := range []string{"counterAccountNumber"} {
			if s, ok := d[k].(string); ok && s != "" {
				d[k] = "****" + last4(s)
			}
		}
	}
	out, err := json.Marshal(m)
	if err != nil {
		return []byte(`{}`)
	}
	return out
}
