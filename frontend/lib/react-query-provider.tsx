"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { shouldRetryQuery } from "@/lib/query-state";

// Queries retry once, and never on a 4xx other than 408/429 (a bad id or a 404 will not fix
// itself). The library default is 3 retries, which kept learners on skeletons for ~7s before the
// error and its "Try again" button showed. Mutations keep the default (no retry).
// staleTime 30 s: AppShell is mounted per page, so with the library default (0) every page change
// and window focus refetched every shown query. Data a page changes is invalidated where it is
// changed; data changed in another tab can be up to 30 s old.
export function ReactQueryProvider({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery, staleTime: 30_000 } } }));
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
