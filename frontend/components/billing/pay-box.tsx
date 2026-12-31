"use client";

// The ways to pay an order (SUB-001): the manual VietQR transfer (P2, matched by hand) and the
// payOS checkout (P3: the payOS QR and page; the order page polls until payOS confirms).
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { formatVnd, safeCheckoutUrl, type Order } from "@/lib/billing";
import { sendEvent } from "@/lib/billing-api";
import { useI18n } from "@/lib/i18n";

export function CopyButton({ value, what }: { value: string; what: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = (next: "done" | "failed") => {
    clearTimeout(timer.current);
    setState(next);
    if (next === "done") timer.current = setTimeout(() => setState("idle"), 1500);
  };
  const done = state === "done";
  return (
    <>
      <button
        type="button"
        className="ds-btn ds-btn-outline ds-btn-sm"
        aria-label={t("upgrade.pay.copy", { what })}
        onClick={() => {
          // No clipboard (insecure page) or no permission (in-app browsers such as Zalo): say so,
          // so the learner does not think the account number was copied.
          let write: Promise<void> | undefined;
          try {
            write = navigator.clipboard?.writeText(value);
          } catch {
            write = undefined;
          }
          if (!write) return show("failed");
          write.then(
            () => show("done"),
            () => show("failed"),
          );
        }}
      >
        <Icon name={done ? "check" : "copy"} />
        <span aria-live="polite">{done ? t("upgrade.pay.copied") : t("upgrade.pay.copy", { what: "" }).trim()}</span>
      </button>
      {state === "failed" && (
        <span role="alert" style={{ color: "var(--ds-danger)", fontSize: "var(--text-sm)" }}>
          {t("upgrade.pay.copyFailed")}
        </span>
      )}
    </>
  );
}

type Row = { label: string; value: string; copy?: string; mono?: boolean };

function PayRows({ rows }: { rows: Row[] }) {
  return (
    <dl className="adm-dl">
      {rows.map((r) => (
        <div key={r.label} style={{ display: "contents" }}>
          <dt>{r.label}</dt>
          <dd
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <span style={{ fontWeight: 700 }} className={r.mono ? "adm-mono" : undefined}>
              {r.value}
            </span>
            {r.copy && <CopyButton value={r.copy} what={r.label} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Manual VietQR transfer (payOS off): the owner matches the transfer by hand. */
export function PayBox({ order }: { order: Order }) {
  const { t, locale } = useI18n();
  const qr = order.vietqr;
  useEffect(() => {
    sendEvent("checkout_viewed", { priceId: order.priceId });
  }, [order.priceId]);
  if (!qr) return null;
  const amount = formatVnd(qr.amount, locale);
  const rows: Row[] = [
    {
      label: t("upgrade.pay.bank"),
      value: qr.bankName ? `${qr.bankName} (${qr.bankBin})` : qr.bankBin,
    },
    {
      label: t("upgrade.pay.account"),
      value: qr.accountNo,
      copy: qr.accountNo,
    },
    { label: t("upgrade.pay.name"), value: qr.accountName },
    { label: t("upgrade.pay.amount"), value: amount, copy: String(qr.amount) },
    {
      label: t("upgrade.pay.content"),
      value: qr.content,
      copy: qr.content,
      mono: true,
    },
  ];
  return (
    <section className="ds-card ds-section" aria-labelledby="pay-title">
      <h2 id="pay-title" className="ds-section-title">
        {t("upgrade.pay.title")}
      </h2>
      <div className="pay-qr">
        {/* eslint-disable-next-line @next/next/no-img-element -- external VietQR image (CSP img-src allows img.vietqr.io) */}
        <img src={qr.imageUrl} width={260} height={300} alt={t("upgrade.pay.qrAlt", { amount, code: qr.content })} />
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            minWidth: 0,
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: "var(--text-sm)",
              color: "var(--ds-text-secondary)",
            }}
          >
            {t("upgrade.pay.scan")}
          </p>
          <PayRows rows={rows} />
          <p className="ds-hint" style={{ margin: 0 }}>
            {t("upgrade.pay.contentNote")}
          </p>
          <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>
            {t("upgrade.pay.after", {
              date: new Date(order.expiresAt).toLocaleDateString(locale),
            })}
          </p>
          <p className="ds-hint" style={{ margin: 0 }}>
            {t("upgrade.pay.refund")}
          </p>
        </div>
      </div>
    </section>
  );
}

/** payOS checkout: the QR of the account payOS gave (amount and reference filled in) and a
 * link to the payOS page; the page around it polls until payOS confirms. */
export function PayOSBox({ order, checking }: { order: Order; checking?: boolean }) {
  const { t, locale } = useI18n();
  const p = order.payos;
  useEffect(() => {
    sendEvent("checkout_viewed", { priceId: order.priceId });
  }, [order.priceId]);
  if (!p) return null;
  const amount = formatVnd(p.amount, locale);
  const href = safeCheckoutUrl(p.checkoutUrl);
  const rows: Row[] = p.accountNumber
    ? [
        {
          label: t("upgrade.pay.account"),
          value: p.accountNumber,
          copy: p.accountNumber,
        },
        { label: t("upgrade.pay.name"), value: p.accountName },
        {
          label: t("upgrade.pay.amount"),
          value: amount,
          copy: String(p.amount),
        },
        {
          label: t("upgrade.pay.content"),
          value: p.description,
          copy: p.description,
          mono: true,
        },
      ]
    : [{ label: t("upgrade.pay.amount"), value: amount }];
  return (
    <section className="ds-card ds-section" aria-labelledby="payos-title">
      <h2 id="payos-title" className="ds-section-title">
        {t("upgrade.payos.title")}
      </h2>
      <div className="pay-qr">
        {p.qrImageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- external VietQR image (CSP img-src allows img.vietqr.io)
          <img src={p.qrImageUrl} width={260} height={300} alt={t("upgrade.payos.qrAlt", { amount, code: p.description })} />
        ) : null}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            minWidth: 0,
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: "var(--text-sm)",
              color: "var(--ds-text-secondary)",
            }}
          >
            {t("upgrade.payos.scan")}
          </p>
          <PayRows rows={rows} />
          {href && (
            <a className="ds-btn" href={href} target="_blank" rel="noopener noreferrer" style={{ alignSelf: "flex-start" }}>
              {t("upgrade.payos.open")}
              <Icon name="link" />
              <span className="ds-sr-only"> {t("upgrade.payos.newTab")}</span>
            </a>
          )}
          <p className="pay-wait">
            <span className="pay-wait-dot" aria-hidden />
            {/* The visible line also shows each poll; screen readers hear only the order state
                (this box is shown while the order waits), not a change every few seconds. */}
            <span aria-hidden>{checking ? t("upgrade.payos.lastCheck") : t("upgrade.payos.waiting")}</span>
            <span role="status" className="ds-sr-only">
              {t("upgrade.payos.waiting")}
            </span>
          </p>
          <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>{t("upgrade.payos.auto")}</p>
          <p className="ds-hint" style={{ margin: 0 }}>
            {t("upgrade.payos.expiresAt", {
              time: new Date(order.expiresAt).toLocaleTimeString(locale, {
                hour: "2-digit",
                minute: "2-digit",
              }),
            })}{" "}
            {t("upgrade.payos.via")}
          </p>
        </div>
      </div>
    </section>
  );
}
