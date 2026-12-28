"use client";

// /join/<code>: the older join link (new links are /join#CODE, see app/join/page.tsx). The code
// is saved for the sign-in round trip when the learner is signed out.
import { useParams } from "next/navigation";
import { useEffect } from "react";
import { AppShell } from "@/components/app-shell";
import { JoinView } from "@/components/classes/join-view";
import { normalizeClassCode, savePendingJoin } from "@/lib/classes";

const WIDTH = 760;

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return "";
  }
}

export default function JoinCodePage() {
  const params = useParams<{ code: string }>();
  const code = normalizeClassCode(decode(params.code ?? ""));
  useEffect(() => {
    // Saved before AppShell sends a signed-out learner to /login; cleared by JoinView once
    // signed in.
    if (code) savePendingJoin(window.sessionStorage, code);
  }, [code]);
  return (
    <AppShell width={WIDTH}>
      <div className="fade" style={{ maxWidth: WIDTH, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        <JoinView code={code} />
      </div>
    </AppShell>
  );
}
