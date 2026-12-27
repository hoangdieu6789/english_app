"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { CLASS_SHARED, normalizeClassCode } from "@/lib/classes";
import { learnerClassApi, type LearnerClass } from "@/lib/classes-api";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";
import { queryKeys } from "@/lib/query-keys";
import { httpStatus, queryView } from "@/lib/query-state";

const WIDTH = 760;

function Problem({ title, body }: { title: string; body: string }) {
  const { t } = useI18n();
  return (
    <div className="ds-card">
      <EmptyState
        icon="users"
        title={title}
        body={body}
        action={
          <Link href="/settings#classes" className="ds-btn ds-btn-outline ds-btn-sm">
            <Icon name="back" />
            <span>{t("join.other")}</span>
          </Link>
        }
      />
    </div>
  );
}

/** What the teacher will see, and what never (the consent text, version CLASS_CONSENT_VERSION). */
function SharedList() {
  const { t } = useI18n();
  return (
    <>
      <ul className="cls-shares">
        {CLASS_SHARED.map((k) => (
          <li key={k}>{t(`classes.share.${k}` as MessageKey)}</li>
        ))}
      </ul>
      <p className="ds-hint">{t("classes.privacy.never")}</p>
      <p className="ds-hint">{t("classes.privacy.since")}</p>
    </>
  );
}

// Join a class (SUB-001 P4): /join/<code>. Shows the class, the teacher and exactly what the
// teacher will see, then asks for consent. The code goes to the API only in POST bodies.
export default function JoinPage() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const params = useParams<{ code: string }>();
  const code = normalizeClassCode(decodeURIComponent(params.code ?? ""));
  const preview = useQuery({
    queryKey: ["class-preview", code],
    queryFn: () => learnerClassApi.preview(code ?? ""),
    enabled: code !== null,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const view = queryView(preview);
  const [agree, setAgree] = useState(false);
  const [agreeErr, setAgreeErr] = useState(false);
  const [joined, setJoined] = useState<LearnerClass | null>(null);
  const agreeRef = useRef<HTMLInputElement>(null);
  const join = useMutation({
    mutationFn: () => learnerClassApi.join(code ?? ""),
    onSuccess: (c) => {
      setJoined(c);
      void qc.invalidateQueries({ queryKey: queryKeys.myClasses() });
    },
  });
  const status = httpStatus(preview.error);
  const joinStatus = httpStatus(join.error);

  let body: React.ReactNode;
  if (code === null || status === 404 || joinStatus === 404) {
    body = <Problem title={t("join.bad.title")} body={t("join.bad.body")} />;
  } else if (status === 429 || joinStatus === 429) {
    body = <Problem title={t("join.limited.title")} body={t("join.limited.body")} />;
  } else if (status === 409 || joinStatus === 409) {
    body = <Problem title={t("join.own.title")} body={t("join.own.body")} />;
  } else if (joined) {
    body = (
      <div className="ds-card">
        <EmptyState
          icon="done"
          tone="success"
          title={t("join.done.title", { name: joined.name })}
          body={t("join.done.body")}
          action={
            <div className="cls-actions" style={{ justifyContent: "center" }}>
              <Link href="/settings#classes" className="ds-btn ds-btn-outline ds-btn-sm">
                <Icon name="users" />
                <span>{t("join.toSettings")}</span>
              </Link>
              <Link href="/dashboard" className="ds-btn ds-btn-sm">
                <Icon name="home" />
                <span>{t("join.toHome")}</span>
              </Link>
            </div>
          }
        />
      </div>
    );
  } else if (view.loading) {
    body = (
      <Loading label={t("join.loading")}>
        <SkeletonCard lines={4} />
      </Loading>
    );
  } else if (view.failed) {
    body = <ErrorState message={t("join.err")} onRetry={() => void preview.refetch()} retrying={view.retrying} />;
  } else if (preview.data) {
    const p = preview.data;
    body = (
      <section className="ds-card ds-section" aria-labelledby="join-title">
        <h2 id="join-title" className="ds-section-title" style={{ overflowWrap: "anywhere" }}>
          {p.name}
        </h2>
        <dl className="adm-dl">
          <dt>{t("join.class")}</dt>
          <dd>{p.name}</dd>
          <dt>{t("join.teacher")}</dt>
          <dd>{p.teacherEmail}</dd>
        </dl>
        <h3 className="ds-sub-title">{t("join.sees.title")}</h3>
        <SharedList />
        <form
          style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-3)" }}
          onSubmit={(e) => {
            e.preventDefault();
            if (join.isPending) return;
            if (!agree) {
              setAgreeErr(true);
              agreeRef.current?.focus();
              return;
            }
            join.mutate();
          }}
        >
          <label className="auth-check">
            <input
              ref={agreeRef}
              type="checkbox"
              checked={agree}
              aria-invalid={agreeErr && !agree ? true : undefined}
              aria-describedby={agreeErr && !agree ? "join-agree-err" : undefined}
              onChange={(e) => {
                setAgree(e.target.checked);
                setAgreeErr(false);
              }}
            />
            <span>{t("join.agree", { teacher: p.teacherEmail })}</span>
          </label>
          {agreeErr && !agree && (
            <p id="join-agree-err" role="alert" className="cls-error">
              {t("join.agreeRequired")}
            </p>
          )}
          <div className="cls-actions">
            <button type="submit" className="ds-btn" aria-disabled={join.isPending || undefined}>
              <Icon name={join.isPending ? "loading" : "users"} spin={join.isPending} />
              <span>{t("join.submit")}</span>
            </button>
          </div>
          {join.isError && joinStatus !== 404 && joinStatus !== 409 && joinStatus !== 429 && (
            <p role="alert" className="cls-error">
              {join.error.message || t("join.failed")}
            </p>
          )}
        </form>
      </section>
    );
  }

  return (
    <AppShell width={WIDTH}>
      <div className="fade" style={{ maxWidth: WIDTH, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        {body}
      </div>
    </AppShell>
  );
}
