"use client";

// /join#CODE (SUB-001 P4 review): the class join link. The code is in the fragment, which no
// server ever sees (no access log, no Referer). The page reads it once, takes it out of the
// address bar (like /register#invite=) and, only when nobody is signed in, keeps it for the
// sign-in round trip (sessionStorage, an hour). A signed-in learner's code is never stored, so
// it cannot be left behind for the next person on a shared browser (logout clears it too).
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { JoinView } from "@/components/classes/join-view";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { joinCodeFromHash, savePendingJoin } from "@/lib/classes";
import { urlWithoutHash } from "@/lib/invite-link";
import { useSessionStore } from "@/lib/session-store";

const WIDTH = 760;

export default function JoinPage() {
  // undefined: the fragment is not read yet (first render, also on the server).
  const [code, setCode] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    // Also on hashchange: pasting a join link into a tab already on /join only changes the
    // fragment (no page load).
    function readCode() {
      const hash = window.location.hash;
      if (!hash) {
        setCode((c) => (c === undefined ? null : c));
        return;
      }
      const c = joinCodeFromHash(hash);
      window.history.replaceState(window.history.state, "", urlWithoutHash(window.location.pathname, window.location.search));
      if (c && !useSessionStore.getState().user) savePendingJoin(window.sessionStorage, c);
      setCode(c);
    }
    readCode();
    window.addEventListener("hashchange", readCode);
    return () => window.removeEventListener("hashchange", readCode);
  }, []);
  return (
    <AppShell width={WIDTH}>
      <div className="fade" style={{ maxWidth: WIDTH, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        {code === undefined ? (
          <Loading>
            <SkeletonCard lines={4} />
          </Loading>
        ) : (
          <JoinView key={code ?? ""} code={code} />
        )}
      </div>
    </AppShell>
  );
}
