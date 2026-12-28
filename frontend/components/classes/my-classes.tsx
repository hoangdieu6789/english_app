"use client";

// Settings → Classes (SUB-001 P4): join a teacher's class by code (the consent is on the join
// page) and the classes the learner is in, with Leave.

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InlineConfirm, useFocusReturn } from "@/components/admin/admin-ui";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { joinPath, normalizeClassCode } from "@/lib/classes";
import { learnerClassApi, myClassesQuery } from "@/lib/classes-api";
import { useI18n } from "@/lib/i18n";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";

export function MyClasses() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const qc = useQueryClient();
  const focus = useFocusReturn();
  const q = useQuery(myClassesQuery);
  const view = queryView(q);
  const [code, setCode] = useState("");
  const [codeErr, setCodeErr] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const leave = useMutation({
    mutationFn: (id: string) => learnerClassApi.leave(id),
    onSuccess: () => {
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: queryKeys.myClasses() });
    },
  });
  const classes = q.data?.classes ?? [];
  const confirmed = classes.find((c) => c.id === confirm);
  return (
    <>
      <p className="ds-hint" style={{ marginTop: 0 }}>
        {t("myClasses.intro")}
      </p>
      <form
        className="cls-row"
        onSubmit={(e) => {
          e.preventDefault();
          const c = normalizeClassCode(code);
          if (!c) {
            setCodeErr(true);
            return;
          }
          router.push(joinPath(c));
        }}
      >
        <label className="adm-field">
          <span>{t("myClasses.codeLabel")}</span>
          <input
            className="ds-input adm-mono"
            style={{ fontSize: "var(--text-base)", textTransform: "uppercase" }}
            value={code}
            maxLength={12}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder={t("myClasses.codePlaceholder")}
            aria-invalid={codeErr ? true : undefined}
            aria-describedby={codeErr ? "my-classes-code-err" : undefined}
            onChange={(e) => {
              setCode(e.target.value);
              setCodeErr(false);
            }}
          />
        </label>
        <button type="submit" className="ds-btn ds-btn-outline">
          <span>{t("myClasses.continue")}</span>
          <Icon name="next" />
        </button>
      </form>
      {codeErr && (
        <p id="my-classes-code-err" role="alert" className="cls-error">
          {t("myClasses.badCode")}
        </p>
      )}

      <h3 className="ds-sub-title">{t("myClasses.listTitle")}</h3>
      {view.loading && (
        <Loading>
          <SkeletonRows rows={2} />
        </Loading>
      )}
      {view.failed && <ErrorState message={t("myClasses.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {q.data && classes.length === 0 && <p className="ds-hint">{t("myClasses.empty")}</p>}
      {classes.length > 0 && (
        <ul className="cls-list">
          {classes.map((c) => (
            <li key={c.id}>
              <div className="cls-list-main">
                <span style={{ fontWeight: 700, overflowWrap: "anywhere" }}>{c.name}</span>
                <span className="cls-meta">
                  <span style={{ overflowWrap: "anywhere" }}>{t("myClasses.teacher", { email: c.teacherEmail })}</span>
                  <span>{t("myClasses.joined", { date: new Date(c.joinedAt).toLocaleDateString(locale) })}</span>
                </span>
              </div>
              <button
                ref={focus.ref(c.id)}
                type="button"
                className="ds-btn ds-btn-text ds-btn-sm"
                aria-label={t("myClasses.leaveLabel", { name: c.name })}
                aria-expanded={confirm === c.id}
                onClick={() => setConfirm(c.id)}
              >
                <Icon name="logout" />
                <span>{t("myClasses.leave")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {confirmed && (
        <InlineConfirm
          question={t("myClasses.leave.question", { name: confirmed.name })}
          action={t("myClasses.leave")}
          busy={leave.isPending}
          error={leave.isError ? t("myClasses.leave.failed") : ""}
          onConfirm={() => leave.mutate(confirmed.id)}
          onCancel={() => {
            setConfirm(null);
            focus.ask(confirmed.id);
          }}
        />
      )}
    </>
  );
}
