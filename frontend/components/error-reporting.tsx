"use client";

import { useEffect } from "react";
import { installErrorReporting } from "@/lib/error-report";

/** Sends uncaught browser errors and unhandled rejections to the backend (lib/error-report.ts). Renders nothing. */
export function ErrorReporting() {
  useEffect(() => installErrorReporting(), []);
  return null;
}
