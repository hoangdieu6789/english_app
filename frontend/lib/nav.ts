// Pages in the app shell (components/app-shell.tsx). No React here, so scripts/nav.test.mjs can check it.
import type { IconName } from "@/components/icon";

export type PageKey = "dashboard" | "practice" | "listen" | "history" | "review" | "games" | "progress" | "settings" | "chunking" | "pairs" | "mockTest" | "sounds" | "admin" | "upgrade" | "teacher" | "join" | "assignments";

// Sidebar groups, by what the learner does (heading: nav.group.<key>). Home sits above them.
export type NavGroup = "speak" | "sounds" | "words" | "track";
export const NAV_GROUPS: NavGroup[] = ["speak", "sounds", "words", "track"];

// One name per page: nav.<key> is the sidebar label, the page title, the phone tab label and the
// name links, cards and back links use. Never a second name for the same page.
// group: null = above the groups (Home).
// phone: false = on phones the page sits in the "More" menu of the bottom bar, not in a tab
// (a phone fits five tabs plus "More" with every label readable, also at 320px).
export const NAV_ITEMS: { key: PageKey; href: string; icon: IconName; group: NavGroup | null; phone: boolean }[] = [
  { key: "dashboard", href: "/dashboard", icon: "home", group: null, phone: true },
  { key: "practice", href: "/practice", icon: "practice", group: "speak", phone: true },
  { key: "mockTest", href: "/mock-test", icon: "mockTest", group: "speak", phone: false },
  { key: "sounds", href: "/sounds", icon: "mouth", group: "sounds", phone: false },
  { key: "pairs", href: "/pairs", icon: "pairs", group: "sounds", phone: false },
  { key: "listen", href: "/listen", icon: "headphones", group: "words", phone: true },
  { key: "review", href: "/review", icon: "review", group: "words", phone: true },
  { key: "games", href: "/games", icon: "games", group: "words", phone: true },
  // Progress is in "More" on phones: its name is wider than a 320px tab, and Home shows the key
  // numbers (streak, band, minutes) with a link to it.
  { key: "progress", href: "/progress", icon: "progress", group: "track", phone: false },
  { key: "history", href: "/history", icon: "history", group: "track", phone: false },
];
export const PHONE_TABS = NAV_ITEMS.filter((i) => i.phone);
export const PHONE_MORE = NAV_ITEMS.filter((i) => !i.phone);
// Pages not in the main nav: the account menu (settings; admin for owners and admins only) and
// links inside pages (chunking guide).
export const OTHER_PAGES: { key: PageKey; href: string }[] = [
  { key: "settings", href: "/settings" },
  { key: "chunking", href: "/chunking" },
  { key: "admin", href: "/admin" },
  { key: "upgrade", href: "/upgrade" },
  // SUB-001 P4: teacher pages (account menu, teachers and the owner only) and the join page.
  { key: "teacher", href: "/teacher" },
  { key: "join", href: "/join" },
  // CLS-002: the learner's class homework (dashboard card, links inside pages).
  { key: "assignments", href: "/assignments" },
];

// Phone tab bar (same value as `max-width: 899px` in app/globals.css).
export const PHONE_QUERY = "(max-width: 899px)";

// A phone tab label is the page's name (nav.<key>). Six tabs at 320px are 52.6px wide (no gap
// between them). A name may wrap onto two lines at a space, but no word may be wider than this at
// --text-xs (14px) bold, or it would be cut. The same holds at 360px with a 112.5% root font.
// Checked by scripts/nav.test.mjs with measured Nunito widths.
export const TAB_WORD_MAX_PX = 52;
