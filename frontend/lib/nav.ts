// Pages in the app shell (components/app-shell.tsx). No React here, so scripts/nav.test.mjs can check it.
import type { IconName } from "@/components/icon";

export type PageKey = "dashboard" | "practice" | "listen" | "history" | "review" | "games" | "progress" | "settings" | "chunking" | "pairs" | "mockTest" | "sounds";

// phone: false = on phones the page sits in the "More" menu of the bottom bar, not in a tab
// (a phone fits five tabs plus "More" with every label readable, also at 320px).
export const NAV_ITEMS: { key: PageKey; href: string; icon: IconName; phone: boolean }[] = [
  { key: "dashboard", href: "/dashboard", icon: "home", phone: true },
  { key: "practice", href: "/practice", icon: "practice", phone: true },
  { key: "listen", href: "/listen", icon: "headphones", phone: true },
  { key: "pairs", href: "/pairs", icon: "pairs", phone: false },
  { key: "sounds", href: "/sounds", icon: "mouth", phone: false },
  { key: "history", href: "/history", icon: "history", phone: false },
  { key: "review", href: "/review", icon: "review", phone: true },
  { key: "games", href: "/games", icon: "games", phone: false },
  { key: "mockTest", href: "/mock-test", icon: "mockTest", phone: false },
  { key: "progress", href: "/progress", icon: "progress", phone: true },
];
export const PHONE_TABS = NAV_ITEMS.filter((i) => i.phone);
export const PHONE_MORE = NAV_ITEMS.filter((i) => !i.phone);
// Pages not in the main nav: the account menu (settings) and links inside pages (chunking guide).
export const OTHER_PAGES: { key: PageKey; href: string }[] = [
  { key: "settings", href: "/settings" },
  { key: "chunking", href: "/chunking" },
];

// Phone tab bar (same value as `max-width: 899px` in app/globals.css).
export const PHONE_QUERY = "(max-width: 899px)";

// Longest bottom-tab label (nav.short.*), in characters. Six tabs at 320px are 51px wide; seven
// letters at --text-xs (14px) bold are at most ~48px ("Tiến độ"), so 7 keeps every label whole at
// 320px, and at 360px with a 112.5% root font. Checked by scripts/nav.test.mjs.
export const SHORT_LABEL_MAX = 7;
