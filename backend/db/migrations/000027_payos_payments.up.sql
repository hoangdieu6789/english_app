-- SUB-001 P3: payOS (polling-first, webhook-ready), provider transactions, webhook events and
-- the renewal e-mail log. P2 (000026) made payment_orders with provider 'manual' | 'payos';
-- this adds what a payOS order needs.

-- payOS identifies a payment link by an integer orderCode (JS safe integer range). Our order
-- keeps its SPK code (the transfer memo, also sent to payOS as the description).
ALTER TABLE payment_orders
  ADD COLUMN provider_order_code BIGINT NULL UNIQUE
    CHECK (provider_order_code > 0 AND provider_order_code <= 9007199254740991),
  ADD COLUMN provider_ref        TEXT NULL CHECK (char_length(provider_ref) <= 100),  -- paymentLinkId
  ADD COLUMN provider_status     TEXT NULL CHECK (char_length(provider_status) <= 20), -- last payOS status (PENDING, PAID, …)
  ADD COLUMN checkout_url        TEXT NULL CHECK (char_length(checkout_url) <= 500),
  ADD COLUMN qr_code             TEXT NULL CHECK (char_length(qr_code) <= 1000),     -- VietQR payload string from payOS
  -- Where the learner pays (payOS answer: bin, accountNumber, accountName, amount, description);
  -- the page draws the QR image from it with the VietQR Quick Link (same as P2).
  ADD COLUMN pay_to              JSONB NULL,
  ADD COLUMN provider_checked_at TIMESTAMPTZ NULL,  -- last status call (the poll throttle claims it)
  ADD COLUMN provider_checks     INT NOT NULL DEFAULT 0 CHECK (provider_checks >= 0),
  ADD COLUMN provider_error      TEXT NULL CHECK (char_length(provider_error) <= 300), -- last failed call (no secrets)
  ADD COLUMN closed_at           TIMESTAMPTZ NULL,  -- expired / canceled time (payOS orders)
  -- Link creation is claimed per order (one payOS create call at a time): 'creating' while a
  -- call is in flight, 'ready' once the link is stored, 'failed' after a definite error. A claim
  -- older than the call timeout is stale and may be taken over with a NEW orderCode.
  ADD COLUMN link_state          TEXT NULL CHECK (link_state IN ('creating', 'ready', 'failed')),
  ADD COLUMN link_claimed_at     TIMESTAMPTZ NULL,
  -- Reconcile runs in a row whose status check failed for this order (reset when payOS answers
  -- for it). An order that keeps failing on its own while payOS answers for others gets its own
  -- owner alert (order_check_failing) instead of counting on the outage alert.
  ADD COLUMN provider_fail_runs  INT NOT NULL DEFAULT 0 CHECK (provider_fail_runs >= 0),
  ADD CONSTRAINT payment_orders_payos_code CHECK (provider <> 'payos' OR provider_order_code IS NOT NULL);

-- Every payOS orderCode ever issued for an order (the current one and the ones replaced after
-- a stale or failed link attempt: payOS may still have made those links). Polling, the
-- webhook and the reconcile job map ANY of them to the order, so money paid on an old link is
-- never lost.
CREATE TABLE order_provider_codes (
  provider_order_code BIGINT PRIMARY KEY
    CHECK (provider_order_code > 0 AND provider_order_code <= 9007199254740991),
  order_id            UUID NOT NULL REFERENCES payment_orders(id) ON DELETE CASCADE,
  provider            TEXT NOT NULL CHECK (provider IN ('payos')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  replaced_at         TIMESTAMPTZ NULL,           -- no longer the order's current code
  checked_at          TIMESTAMPTZ NULL,           -- last status call for a replaced code
  last_status         TEXT NULL CHECK (char_length(last_status) <= 20)
);
CREATE INDEX idx_order_provider_codes_order ON order_provider_codes(order_id);
CREATE INDEX idx_order_provider_codes_replaced ON order_provider_codes(created_at) WHERE replaced_at IS NOT NULL;

-- Money the owner must look at (amount mismatch, money on a closed / already paid order,
-- verified money for an unknown orderCode, one bank reference reported for two orders), and
-- payOS trouble a person must see (payOS status calls failing: ONE alert per outage, not one
-- per order; an order expired because payOS does not know its code). Shown at the top of
-- Admin → Overview until resolved.
CREATE TABLE admin_alerts (
  id                  BIGSERIAL PRIMARY KEY,
  kind                TEXT NOT NULL CHECK (kind IN ('mismatch', 'late_payment', 'unknown_order',
                        'duplicate_reference', 'provider_unavailable', 'expired_unknown', 'answer_refused',
                        'possible_double_payment', 'order_check_failing')),
  order_id            UUID NULL REFERENCES payment_orders(id) ON DELETE SET NULL,
  provider_order_code BIGINT NULL,
  amount_vnd          BIGINT NULL,
  reference           TEXT NULL CHECK (char_length(reference) <= 100),
  detail              JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),  -- first seen
  -- provider_unavailable: how many failed status calls the open outage alert stands for, and
  -- the last one (the last error is in detail). Other kinds: 1, NULL.
  occurrences         INT NOT NULL DEFAULT 1 CHECK (occurrences >= 1),
  last_seen_at        TIMESTAMPTZ NULL,
  resolved_at         TIMESTAMPTZ NULL,
  resolved_by         UUID NULL REFERENCES users(id) ON DELETE SET NULL  -- NULL + resolved: auto-resolved
);
CREATE INDEX idx_admin_alerts_open ON admin_alerts(created_at DESC) WHERE resolved_at IS NULL;
-- One alert per bank transaction and kind (polls and webhook retries report it again).
CREATE UNIQUE INDEX uq_admin_alerts_ref ON admin_alerts(kind, reference) WHERE reference IS NOT NULL;
-- At most one open payOS outage alert (failed calls update it; it resolves itself at the end of
-- a reconcile run once payOS has answered and no call failed for a quiet period, and the next
-- outage opens a new one).
CREATE UNIQUE INDEX uq_admin_alerts_outage ON admin_alerts(kind)
  WHERE kind = 'provider_unavailable' AND resolved_at IS NULL;

-- Renewal reminder e-mails can be turned off (signed unsubscribe link in every mail).
ALTER TABLE users ADD COLUMN reminders_opt_out_at TIMESTAMPTZ NULL;

-- The reconcile job: pending payOS orders by age.
CREATE INDEX idx_orders_payos_pending ON payment_orders(created_at)
  WHERE status = 'pending' AND provider = 'payos';

-- Money that reached an order through the provider (seen by polling or the webhook). The
-- bank reference is the idempotency key: a transaction is recorded once, however many polls
-- and webhook retries report it. Payer account numbers are masked (last 4) before insert.
CREATE TABLE payment_transactions (
  id                     BIGSERIAL PRIMARY KEY,
  provider               TEXT NOT NULL CHECK (provider IN ('payos')),
  reference              TEXT NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 100),
  order_id               UUID NULL REFERENCES payment_orders(id) ON DELETE CASCADE,
  provider_order_code    BIGINT NULL,
  amount_vnd             BIGINT NOT NULL,
  transaction_at         TEXT NULL CHECK (char_length(transaction_at) <= 40), -- as payOS sends it
  counter_account_name   TEXT NULL CHECK (char_length(counter_account_name) <= 120),
  counter_account_last4  TEXT NULL CHECK (counter_account_last4 ~ '^[0-9A-Za-z]{0,4}$'),
  counter_bank           TEXT NULL CHECK (char_length(counter_bank) <= 120),
  source                 TEXT NOT NULL CHECK (source IN ('poll', 'webhook', 'check')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, reference)
);
CREATE INDEX idx_payment_transactions_order ON payment_transactions(order_id);

-- Webhook calls as received: verified calls with the body (payer account number masked, the
-- signature dropped); calls
-- with a bad signature keep only a short trace (first 512 bytes + SHA-256 + size), are capped
-- per minute, and are deleted after 30 days (daily clean-up while payOS is on). Verified rows
-- are accounting records.
CREATE TABLE payment_webhook_events (
  id                  BIGSERIAL PRIMARY KEY,
  provider            TEXT NOT NULL CHECK (provider IN ('payos')),
  provider_order_code BIGINT NULL,
  reference           TEXT NULL CHECK (char_length(reference) <= 100),
  amount_vnd          BIGINT NULL,
  payload             JSONB NOT NULL,
  signature_ok        BOOLEAN NOT NULL,
  outcome             TEXT NULL CHECK (outcome IN ('paid', 'duplicate', 'already_paid', 'mismatch',
                        'late_payment', 'unknown_order', 'duplicate_reference', 'not_success', 'bad_signature',
                        'invalid', 'error')),
  error               TEXT NULL CHECK (char_length(error) <= 300),
  remote_ip           INET NULL,
  received_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at        TIMESTAMPTZ NULL
);
CREATE INDEX idx_webhook_events_code ON payment_webhook_events(provider_order_code, received_at DESC);
CREATE INDEX idx_webhook_events_bad ON payment_webhook_events(received_at) WHERE NOT signature_ok;

-- Renewal reminder e-mails: one row per (plan block, kind), claimed before sending, so a
-- reminder goes out at most once per claim even with several API replicas. A failed send is
-- retried by the next run (attempts ≤ 3) while its window is open; a row stuck in 'sending'
-- (the process died mid-send) is taken again after 1 hour, so in that rare case a mail can go
-- out twice rather than never.
CREATE TABLE renewal_reminders (
  subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('t7', 't3', 't1', 'last_day', 'grace')),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ends_at         TIMESTAMPTZ NOT NULL,        -- the end of the run the mail was about
  status          TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  attempts        INT NOT NULL DEFAULT 1 CHECK (attempts >= 0),
  error           TEXT NULL CHECK (char_length(error) <= 300),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at         TIMESTAMPTZ NULL,
  PRIMARY KEY (subscription_id, kind)
);
CREATE INDEX idx_renewal_reminders_user ON renewal_reminders(user_id, created_at DESC);
