"use client";

// Class seats (CLS-002 A2). Teacher: the seats and grading pool of each own class, Premium
// from 5 active seats, the price list and how to buy (manual VietQR transfer, then the owner
// adds the seats). Admin: every grant, the pools, and the grant form (trial / free grant;
// paid grants need the owner and the exact price).

import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InlineConfirm, Pager, useDay } from "@/components/admin/admin-ui";
import { CopyBtn } from "@/components/classes/class-ui";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { PoolLine } from "@/components/homework/teacher-homework";
import { ADMIN_PAGE_SIZE } from "@/lib/admin-api";
import { seatPrice } from "@/lib/homework";
import { adminSeatsApi, homeworkApi, type SeatGrant } from "@/lib/homework-api";
import { adminClassApi, type AdminClass } from "@/lib/classes-api";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";

function useVnd() {
  const { locale } = useI18n();
  return (n: number) => `${n.toLocaleString(locale)} ₫`;
}

/** Teacher home: seats, pools and the price list. */
export function TeacherSeats() {
  const { t } = useI18n();
  const vnd = useVnd();
  const day = useDay();
  const q = useQuery({ queryKey: queryKeys.teacherPool(), queryFn: homeworkApi.pool });
  const view = queryView(q);
  const p = q.data;
  const withSeats = (p?.classes ?? []).filter((c) => c.seats > 0 || c.gradingUsed > 0);
  return (
    <section className="ds-card ds-section" aria-labelledby="hw-seats-title">
      <div className="ds-section-head">
        <h2 id="hw-seats-title" className="ds-section-title">
          {t("seats.title")}
        </h2>
        {p && (
          <span className="adm-chip" data-tone={p.premium ? "success" : undefined}>
            {p.premium ? t("seats.premiumOn") : t("seats.active", { n: p.activeSeats })}
          </span>
        )}
      </div>
      {view.loading && (
        <Loading>
          <SkeletonRows rows={2} />
        </Loading>
      )}
      {view.failed && <ErrorState compact message={t("seats.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {p && (
        <>
          <p className="ds-hint">
            {t("seats.how", { grading: p.prices.gradingUnits, speech: p.prices.speechUnits, cap: p.prices.dailyCap })}
          </p>
          {withSeats.length > 0 ? (
            <ul className="cls-list">
              {withSeats.map((c) => (
                <li key={c.classId} style={{ display: "block" }}>
                  <div className="cls-meta" style={{ justifyContent: "space-between" }}>
                    <b style={{ color: "var(--ds-text)", overflowWrap: "anywhere" }}>{c.className}</b>
                    {c.seatsEndAt && <span>{t("seats.until", { date: day(c.seatsEndAt) })}</span>}
                  </div>
                  <PoolLine pool={c} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="ds-hint">{t("seats.none")}</p>
          )}
          <div className="hw-prices">
            <div className="cls-sub">{t("seats.prices")}</div>
            <ul className="cls-shares">
              <li>{t("seats.price.month", { price: vnd(p.prices.month), min: p.prices.minSeats })}</li>
              <li>{t("seats.price.three", { price: vnd(p.prices.threeMonths) })}</li>
              {!p.trialUsed && <li>{t("seats.price.trial", { seats: p.prices.trialSeats, days: p.prices.trialDays })}</li>}
              <li>{t("seats.price.premium", { n: p.premiumMinSeats })}</li>
            </ul>
            <p className="ds-hint">{t("seats.buy")}</p>
          </div>
        </>
      )}
    </section>
  );
}

/** Find a class by name or teacher e-mail and use its ID (no UUID pasting). */
function ClassPicker({ picked, onPick }: { picked: AdminClass | null; onPick: (c: AdminClass) => void }) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);
  const found = useQuery({
    queryKey: queryKeys.adminClasses({ q, page: 1, picker: true }),
    queryFn: () => adminClassApi.list(q, 1),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  });
  const list = q.length >= 2 ? (found.data?.classes ?? []).filter((c) => !c.archived).slice(0, 5) : [];
  return (
    <div className="hw-step adm-wide">
      <label className="adm-field">
        <span>{t("seats.grant.find")}</span>
        <input className="ds-input" type="search" value={search} maxLength={254} placeholder={t("seats.grant.findPlaceholder")} onChange={(e) => setSearch(e.target.value)} />
      </label>
      {q.length >= 2 && found.data && list.length === 0 && <p className="ds-hint">{t("seats.grant.pickNone")}</p>}
      {list.length > 0 && (
        <ul className="hw-pick" aria-label={t("seats.grant.pick")}>
          {list.map((c) => (
            <li key={c.id}>
              <span>
                <b>{c.name}</b> <span className="cls-sub">{c.teacherEmail}</span>
              </span>
              <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" aria-pressed={picked?.id === c.id} onClick={() => onPick(c)}>
                <span>{t("seats.grant.use", { name: c.name })}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {picked && (
        <p className="ds-hint" role="status">
          {t("seats.grant.picked", { name: picked.name, email: picked.teacherEmail })}
        </p>
      )}
    </div>
  );
}

const SOURCES = ["trial", "grant", "manual_payment", "founding"] as const;
type Source = (typeof SOURCES)[number];

function GrantForm({ canWrite, onDone }: { canWrite: boolean; onDone: () => void }) {
  const { t } = useI18n();
  const vnd = useVnd();
  const [classId, setClassId] = useState("");
  const [picked, setPicked] = useState<AdminClass | null>(null);
  const [source, setSource] = useState<Source>("trial");
  const [seats, setSeats] = useState(10);
  const [months, setMonths] = useState(1);
  const [ref, setRef] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const paid = source === "manual_payment" || source === "founding";
  const price = paid ? seatPrice(source, seats, months) : null;
  const grant = useMutation({
    mutationFn: () =>
      adminSeatsApi.grant(classId.trim(), {
        source,
        ...(source === "trial" ? {} : { seats, months }),
        ...(paid && price !== null ? { amountVnd: price, paymentRef: ref.trim() } : {}),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      }),
    onSuccess: () => {
      setDone(true);
      setError("");
      onDone();
    },
    onError: (e: Error) => setError(e.message || t("seats.grant.failed")),
  });
  const sources = SOURCES.filter((s) => canWrite || s === "trial" || s === "grant");
  return (
    <form
      className="adm-form"
      onSubmit={(e) => {
        e.preventDefault();
        setDone(false);
        if (!grant.isPending) grant.mutate();
      }}
    >
      <ClassPicker
        picked={picked && picked.id === classId.trim() ? picked : null}
        onPick={(c) => {
          setPicked(c);
          setClassId(c.id);
        }}
      />
      <label className="adm-field adm-wide">
        <span>{t("seats.grant.classId")}</span>
        <input className="ds-input adm-mono" required value={classId} maxLength={40} placeholder="00000000-0000-0000-0000-000000000000" onChange={(e) => setClassId(e.target.value)} />
      </label>
      <label className="adm-field">
        <span>{t("seats.grant.source")}</span>
        <select
          className="ds-input"
          value={source}
          onChange={(e) => {
            const s = e.target.value as Source;
            setSource(s);
            if (s === "trial") setSeats(10);
            else if (seats < 5 && s !== "grant") setSeats(5);
            if (s === "manual_payment" && months !== 1 && months !== 3) setMonths(1);
          }}
        >
          {sources.map((s) => (
            <option key={s} value={s}>
              {t(`seats.source.${s}` as MessageKey)}
            </option>
          ))}
        </select>
      </label>
      {source !== "trial" && (
        <>
          <label className="adm-field">
            <span>{t("seats.grant.seats")}</span>
            <input className="ds-input" type="number" min={source === "grant" ? 1 : 5} max={200} value={seats} onChange={(e) => setSeats(Number(e.target.value))} />
          </label>
          <label className="adm-field">
            <span>{t("seats.grant.months")}</span>
            {source === "manual_payment" ? (
              <select className="ds-input" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                <option value={1}>1</option>
                <option value={3}>3</option>
              </select>
            ) : (
              <input className="ds-input" type="number" min={1} max={12} value={months} onChange={(e) => setMonths(Number(e.target.value))} />
            )}
          </label>
        </>
      )}
      {paid && (
        <label className="adm-field">
          <span>{t("seats.grant.ref")}</span>
          <input className="ds-input" required value={ref} maxLength={120} placeholder="FT26…" onChange={(e) => setRef(e.target.value)} />
        </label>
      )}
      {(source === "grant" || paid) && (
        <label className="adm-field adm-wide">
          <span>{t("seats.grant.reason")}</span>
          <input className="ds-input" required={source === "grant"} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      <p className="ds-hint adm-wide" aria-live="polite">
        {source === "trial" ? t("seats.grant.trialHint") : paid ? (price !== null ? t("seats.grant.amount", { amount: vnd(price) }) : t("seats.grant.noPrice")) : t("seats.grant.freeHint")}
      </p>
      <div className="cls-actions adm-wide">
        <button type="submit" className="ds-btn" aria-disabled={grant.isPending || (paid && price === null) || undefined}>
          <Icon name={grant.isPending ? "loading" : "premium"} spin={grant.isPending} />
          <span>{t("seats.grant.submit")}</span>
        </button>
        {done && (
          <span role="status" className="cls-sub hw-eye">
            <Icon name="check" /> {t("seats.grant.done")}
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="cls-error adm-wide">
          {error}
        </p>
      )}
    </form>
  );
}

/** Admin → Seats. */
export function AdminSeats({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const vnd = useVnd();
  const day = useDay();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState({ q: "", page: 1 });
  const [cancel, setCancel] = useState<SeatGrant | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setFilter((f) => (f.q === search ? f : { q: search, page: 1 })), 300);
    return () => clearTimeout(id);
  }, [search]);
  const q = useQuery({ queryKey: queryKeys.adminSeats(filter), queryFn: () => adminSeatsApi.list(filter.q, filter.page), placeholderData: keepPreviousData });
  const view = queryView(q);
  const refresh = () => void qc.invalidateQueries({ queryKey: queryKeys.admin() });
  const doCancel = useMutation({
    mutationFn: (g: SeatGrant) => adminSeatsApi.cancel(g.id, cancelReason.trim()),
    onSuccess: () => {
      setCancel(null);
      setCancelReason("");
      refresh();
    },
  });
  const d = q.data;
  return (
    <>
      <section className="ds-card ds-section adm-seats-section" aria-labelledby="adm-seat-grant-title">
        <h2 id="adm-seat-grant-title" className="ds-section-title">
          {t("seats.grant.title")}
        </h2>
        <p className="ds-hint">{t("seats.grant.note")}</p>
        <GrantForm canWrite={canWrite} onDone={refresh} />
      </section>
      <section className="ds-card ds-section adm-seats-section" aria-labelledby="adm-pools-title">
        <h2 id="adm-pools-title" className="ds-section-title">
          {t("seats.pools.title")}
        </h2>
        {d && d.pools.length === 0 && <p className="ds-hint">{t("seats.pools.none")}</p>}
        {d && d.pools.length > 0 && (
          <div className="cls-scroll">
          <table className="adm-table" aria-labelledby="adm-pools-title">
            <thead>
              <tr>
                <th scope="col">{t("admin.classes.col.name")}</th>
                <th scope="col">{t("admin.classes.col.teacher")}</th>
                <th scope="col" className="adm-num">{t("seats.col.seats")}</th>
                <th scope="col" className="adm-num">{t("seats.col.grading")}</th>
                <th scope="col" className="adm-num">{t("seats.col.speech")}</th>
                <th scope="col" className="adm-num">{t("seats.col.noSeat")}</th>
              </tr>
            </thead>
            <tbody>
              {d.pools.map((p) => (
                <tr key={p.classId}>
                  <td style={{ fontWeight: 700, overflowWrap: "anywhere" }}>
                    <span className="cls-cell-stack">
                      <span>{p.className}</span>
                      <span className="adm-mono cls-sub">{p.classId}</span>
                      <CopyBtn value={p.classId} label={t("seats.copyId")} />
                    </span>
                  </td>
                  <td data-label={t("admin.classes.col.teacher")} style={{ overflowWrap: "anywhere" }}>{p.teacherEmail}</td>
                  <td data-label={t("seats.col.seats")} className="adm-num">{p.seats}</td>
                  <td data-label={t("seats.col.grading")} className="adm-num">{p.gradingUsed} / {p.gradingLimit}</td>
                  <td data-label={t("seats.col.speech")} className="adm-num">{p.speechUsed} / {p.speechLimit}</td>
                  <td data-label={t("seats.col.noSeat")} className="adm-num">{p.withoutSeat}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>
      <section className="ds-card ds-section adm-seats-section" aria-labelledby="adm-seats-title">
        <div className="ds-section-head">
          <h2 id="adm-seats-title" className="ds-section-title">
            {t("seats.grants.title")}
          </h2>
          {d && <span aria-live="polite" style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("seats.grants.count", { n: d.total })}</span>}
        </div>
        <div className="adm-filters">
          <label className="adm-field">
            <span>{t("admin.classes.search")}</span>
            <input className="ds-input" type="search" value={search} placeholder={t("admin.classes.searchPlaceholder")} onChange={(e) => setSearch(e.target.value)} maxLength={254} />
          </label>
        </div>
        {view.loading && (
          <Loading>
            <SkeletonRows rows={3} />
          </Loading>
        )}
        {view.failed && <ErrorState message={t("seats.grants.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
        {d && d.grants.length === 0 && <EmptyState compact icon="premium" title={t("seats.grants.empty")} body={t("seats.grants.emptyBody")} />}
        {d && d.grants.length > 0 && (
          <div className="cls-scroll">
          <table className="adm-table" aria-labelledby="adm-seats-title">
            <thead>
              <tr>
                <th scope="col">{t("admin.classes.col.name")}</th>
                <th scope="col">{t("admin.classes.col.teacher")}</th>
                <th scope="col">{t("seats.grant.source")}</th>
                <th scope="col" className="adm-num">{t("seats.col.seats")}</th>
                <th scope="col">{t("seats.col.period")}</th>
                <th scope="col" className="adm-num">{t("seats.col.amount")}</th>
                <th scope="col">{t("admin.classes.col.status")}</th>
                {canWrite && <th scope="col"><span className="ds-sr-only">{t("teacher.col.actions")}</span></th>}
              </tr>
            </thead>
            <tbody>
              {d.grants.map((g) => (
                <tr key={g.id}>
                  <td style={{ fontWeight: 700, overflowWrap: "anywhere" }}>{g.className || t("seats.deletedClass")}</td>
                  <td data-label={t("admin.classes.col.teacher")} style={{ overflowWrap: "anywhere" }}>{g.teacherEmail}</td>
                  <td data-label={t("seats.grant.source")}>
                    <span className="cls-cell-stack">
                      <span>{t(`seats.source.${g.source}` as MessageKey)}</span>
                      {g.paymentRef && <span className="adm-mono cls-sub">{g.paymentRef}</span>}
                    </span>
                  </td>
                  <td data-label={t("seats.col.seats")} className="adm-num">{g.seats}</td>
                  <td data-label={t("seats.col.period")} className="adm-date">{day(g.startsAt)} – {day(g.endsAt)}</td>
                  <td data-label={t("seats.col.amount")} className="adm-num">{g.amountVnd ? vnd(g.amountVnd) : t("classes.none")}</td>
                  <td data-label={t("admin.classes.col.status")}>
                    <span>
                      <span className="adm-chip" data-tone={g.active ? "success" : undefined}>
                        {g.canceledAt ? t("seats.canceled") : g.active ? t("admin.classes.active") : t("seats.ended")}
                      </span>
                    </span>
                  </td>
                  {canWrite && (
                    <td>
                      {g.active && (
                        <button type="button" className="ds-btn ds-btn-text ds-btn-sm" aria-expanded={cancel?.id === g.id} onClick={() => setCancel(g)}>
                          <Icon name="close" />
                          <span>{t("seats.cancel")}</span>
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
        {cancel && (
          <div className="hw-step">
            <label className="adm-field">
              <span>{t("seats.cancel.reason")}</span>
              <input className="ds-input" value={cancelReason} maxLength={500} onChange={(e) => setCancelReason(e.target.value)} />
            </label>
            <InlineConfirm
              question={t("seats.cancel.question", { seats: cancel.seats, name: cancel.className })}
              action={t("seats.cancel")}
              busy={doCancel.isPending}
              error={doCancel.isError ? (doCancel.error as Error).message || t("seats.cancel.failed") : ""}
              onConfirm={() => cancelReason.trim() && doCancel.mutate(cancel)}
              onCancel={() => setCancel(null)}
            />
          </div>
        )}
        {d && <Pager page={d.page} total={d.total} pageSize={ADMIN_PAGE_SIZE} onPage={(page) => setFilter({ ...filter, page })} />}
      </section>
    </>
  );
}
