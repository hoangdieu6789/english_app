package service

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// FakeProvider is an in-memory payOS stand-in for tests and local development (PAYOS_FAKE=1,
// only with a localhost FRONTEND_ORIGIN). It signs webhooks with its checksum key the way
// payOS does, so the real verification path runs. AutoPayAfter > 0 (dev) marks a link paid
// that long after it was made.
type FakeProvider struct {
	ChecksumKey  string
	CheckoutBase string // e.g. http://localhost:3000/upgrade/fake-checkout
	AutoPayAfter time.Duration
	Now          func() time.Time

	mu    sync.Mutex
	links map[int64]*fakeLink
	down  atomic.Bool
	delay atomic.Int64 // ns per GetStatus (tests: widen races)
	// createDelay: ns per CreateLink (tests: a slow payOS while other requests arrive).
	createDelay atomic.Int64
	// OnCreate (tests) runs inside CreateLink after the delay, before the link is stored.
	OnCreate func(orderCode int64)

	Creates, Gets, Cancels atomic.Int32
}

type fakeLink struct {
	amount    int64
	status    string
	createdAt time.Time
	txns      []ProviderTxn
	linkID    string
}

// NewFakeProvider returns a fake with the given checksum key.
func NewFakeProvider(checksumKey string) *FakeProvider {
	return &FakeProvider{ChecksumKey: checksumKey, CheckoutBase: "https://pay.payos.vn/web", Now: time.Now, links: map[int64]*fakeLink{}}
}

// Name is "payos": the fake stands in for payOS (orders are stored as payOS orders).
func (f *FakeProvider) Name() string { return ProviderPayOS }

// SetDown makes every call fail with ErrProviderUnavailable (provider outage).
func (f *FakeProvider) SetDown(down bool) { f.down.Store(down) }

// SetDelay slows GetStatus (tests).
func (f *FakeProvider) SetDelay(d time.Duration) { f.delay.Store(int64(d)) }

// SetCreateDelay slows CreateLink (tests).
func (f *FakeProvider) SetCreateDelay(d time.Duration) { f.createDelay.Store(int64(d)) }

// Codes lists the orderCodes that have a link (tests).
func (f *FakeProvider) Codes() []int64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]int64, 0, len(f.links))
	for c := range f.links {
		out = append(out, c)
	}
	return out
}

// CreateLink stores a PENDING link.
func (f *FakeProvider) CreateLink(_ context.Context, r LinkRequest) (*PaymentLink, error) {
	f.Creates.Add(1)
	if d := f.createDelay.Load(); d > 0 {
		time.Sleep(time.Duration(d))
	}
	if h := f.OnCreate; h != nil {
		h(r.OrderCode)
	}
	if f.down.Load() {
		return nil, fmt.Errorf("%w: fake provider is down", ErrProviderUnavailable)
	}
	if r.OrderCode <= 0 || r.Amount <= 0 || r.Description == "" || len(r.Description) > PayOSDescriptionMax {
		return nil, fmt.Errorf("%w: invalid link request", ErrProviderRejected)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.links[r.OrderCode]; ok {
		return nil, fmt.Errorf("%w: order code exists", ErrProviderRejected)
	}
	id := fmt.Sprintf("fake%012d", r.OrderCode)
	f.links[r.OrderCode] = &fakeLink{amount: r.Amount, status: PayOSPending, createdAt: f.Now(), linkID: id}
	return &PaymentLink{PaymentLinkID: id, CheckoutURL: f.CheckoutBase + "/" + id, Status: PayOSPending,
		QRCode: "00020101021238570010A000000727FAKE" + strconv.FormatInt(r.OrderCode, 10),
		PayTo:  PayTo{BIN: "970422", AccountNumber: "VQRQFAKE" + strconv.FormatInt(r.OrderCode%10000, 10), AccountName: "SPEAKUP TEST", Amount: r.Amount, Description: r.Description}}, nil
}

// Pay records a bank transfer of amount to the link (status PAID when the total reaches the
// link amount, UNDERPAID below it). Returns the transaction.
func (f *FakeProvider) Pay(orderCode, amount int64, reference string) ProviderTxn {
	f.mu.Lock()
	defer f.mu.Unlock()
	l := f.links[orderCode]
	if l == nil {
		l = &fakeLink{amount: amount, createdAt: f.Now(), linkID: fmt.Sprintf("fake%012d", orderCode)}
		f.links[orderCode] = l
	}
	t := ProviderTxn{Reference: reference, Amount: amount, TransactionDateTime: f.Now().Format("2006-01-02 15:04:05"),
		CounterAccountName: "NGUYEN VAN B", CounterAccountLast4: "6789", CounterBank: "970436"}
	l.txns = append(l.txns, t)
	paid := int64(0)
	for _, x := range l.txns {
		paid += x.Amount
	}
	if paid >= l.amount {
		l.status = PayOSPaid
	} else {
		l.status = PayOSUnderpaid
	}
	return t
}

// SetStatus forces a link status (EXPIRED, CANCELLED …).
func (f *FakeProvider) SetStatus(orderCode int64, status string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if l := f.links[orderCode]; l != nil {
		l.status = status
	}
}

// GetStatus reads a link.
func (f *FakeProvider) GetStatus(_ context.Context, orderCode int64) (*ProviderStatus, error) {
	f.Gets.Add(1)
	if d := f.delay.Load(); d > 0 {
		time.Sleep(time.Duration(d))
	}
	if f.down.Load() {
		return nil, fmt.Errorf("%w: fake provider is down", ErrProviderUnavailable)
	}
	f.mu.Lock()
	l := f.links[orderCode]
	if l != nil && f.AutoPayAfter > 0 && l.status == PayOSPending && f.Now().Sub(l.createdAt) >= f.AutoPayAfter {
		f.mu.Unlock()
		f.Pay(orderCode, l.amount, "FAKE"+strconv.FormatInt(orderCode, 10))
		f.mu.Lock()
	}
	defer f.mu.Unlock()
	if l == nil {
		return nil, fmt.Errorf("%w: unknown order code", ErrProviderNotFound)
	}
	st := &ProviderStatus{PaymentLinkID: l.linkID, OrderCode: orderCode, Status: l.status, Amount: l.amount}
	for _, t := range l.txns {
		st.AmountPaid += t.Amount
		st.Transactions = append(st.Transactions, t)
	}
	return st, nil
}

// Cancel cancels a pending link.
func (f *FakeProvider) Cancel(_ context.Context, orderCode int64, _ string) error {
	f.Cancels.Add(1)
	if f.down.Load() {
		return fmt.Errorf("%w: fake provider is down", ErrProviderUnavailable)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	l := f.links[orderCode]
	if l == nil {
		return fmt.Errorf("%w: unknown order code", ErrProviderNotFound)
	}
	if l.status == PayOSPending {
		l.status = PayOSCancelled
	}
	return nil
}

// ParseWebhook verifies like payOS.
func (f *FakeProvider) ParseWebhook(body []byte) (*WebhookEvent, error) {
	return parsePayOSWebhook(f.ChecksumKey, body)
}

// WebhookBody builds a payOS webhook body for a transaction, signed with key (tests).
func WebhookBody(key string, orderCode, amount int64, reference string, success bool) []byte {
	code := "00"
	if !success {
		code = "01"
	}
	data := map[string]any{
		"orderCode": orderCode, "amount": amount, "description": "SPKTEST01", "accountNumber": "12345678",
		"reference": reference, "transactionDateTime": "2027-03-10 19:00:00", "currency": "VND",
		"paymentLinkId": fmt.Sprintf("fake%012d", orderCode), "code": code, "desc": "Thành công",
		"counterAccountBankId": "970436", "counterAccountBankName": "Vietcombank", "counterAccountName": "NGUYEN VAN B",
		"counterAccountNumber": "0011223344556789", "virtualAccountName": "", "virtualAccountNumber": "",
	}
	raw, _ := json.Marshal(data)
	sig, _ := PayOSSign(key, raw)
	body, _ := json.Marshal(map[string]any{"code": code, "desc": "success", "success": success, "data": json.RawMessage(raw), "signature": sig})
	return body
}
