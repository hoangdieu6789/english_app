"use client";

import { AppShell } from "@/components/app-shell";
import { MockTest } from "@/components/mock-test";

export default function MockTestPage() {
  return (
    <AppShell width={940}>
      <div className="fade" style={{ maxWidth: 940 }}>
        <MockTest />
      </div>
    </AppShell>
  );
}
