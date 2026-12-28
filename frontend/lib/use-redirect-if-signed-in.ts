"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { authApi } from "./auth-api";
import { nextFromSearch } from "./next-path";

/** On the login / register pages: a learner who is already signed in goes to the dashboard (or
 * to the safe ?next= page, e.g. a homework link). */
export function useRedirectIfSignedIn() {
  const router = useRouter();
  useEffect(() => {
    let cancelled = false;
    authApi
      .me()
      .then(() => {
        if (!cancelled) router.replace(nextFromSearch(window.location.search) ?? "/dashboard");
      })
      .catch(() => {}); // not signed in: stay
    return () => {
      cancelled = true;
    };
  }, [router]);
}
