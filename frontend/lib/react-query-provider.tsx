"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { shouldRetryQuery } from "@/lib/query-state";

// Queries retry once, and never on a 4xx other than 408/429 (a bad id or a 404 will not fix
// itself). The library default is 3 retries, which kept learners on skeletons for ~7s before the
// error and its "Try again" button showed. Mutations keep the default (no retry).
export function ReactQueryProvider({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery } } }));
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
