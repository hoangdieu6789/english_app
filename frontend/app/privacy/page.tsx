import type { Metadata } from "next";
import { LegalDraft } from "@/components/legal-draft";

// A draft: keep it out of search results until the real text is in.
export const metadata: Metadata = { robots: { index: false } };

// Privacy notice: DRAFT placeholder until the real text is supplied (SUB-001 P1-b).
export default function PrivacyPage() {
  return <LegalDraft kind="privacy" />;
}
