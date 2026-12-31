"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { APP_NAME } from "@/lib/brand";
import { progressHeaderQuery } from "@/lib/progress-api";
import { loadState, NO_DATA, shellState } from "@/lib/load-state";
import { reviewCountQuery } from "@/lib/review-api";
import { meQuery } from "@/lib/auth-api";
import { useSessionStore } from "@/lib/session-store";
import { useLogout } from "@/lib/use-logout";
import { setThemeMode, useResolvedDark } from "@/lib/theme";
import { Brand } from "@/components/brand";
import { Icon } from "@/components/icon";
import { Loading, Skeleton } from "@/components/skeleton";
import { isLang, useI18n } from "@/lib/i18n";
import { NAV_GROUPS, NAV_ITEMS, OTHER_PAGES, PHONE_MORE, PHONE_QUERY, PHONE_TABS } from "@/lib/nav";
import { canTeach, isStaff } from "@/lib/roles";
import { authPathWithNext, keepAsNext } from "@/lib/next-path";
import { RenewalBanner } from "@/components/billing/renewal-banner";
import { UpgradeDialog } from "@/components/billing/upgrade-dialog";

function initials(email: string) {
  return email.split("@")[0].slice(0, 2).toUpperCase();
}

function Badge({ n, label, small = false }: { n: number; label: string; small?: boolean }) {
  return (
    <>
      <span
        aria-hidden
        style={{
          marginLeft: small ? 0 : "auto",
          position: small ? "absolute" : "static",
          top: 2,
          right: "calc(50% - 26px)",
          background: "var(--ds-primary)",
          color: "var(--ds-primary-contrast)",
          fontSize: "var(--text-xs)",
          fontWeight: 800,
          minWidth: small ? 22 : 24,
          height: small ? 22 : 24,
          borderRadius: 99,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "0 6px",
        }}
      >
        {n}
      </span>
      {/* The link's name says what the number means: "Notebook, 3 cards due". */}
      <span className="ds-sr-only">{label}</span>
    </>
  );
}

function Avatar({ email }: { email: string }) {
  return (
    <span
      aria-hidden
      style={{
        width: 36,
        height: 36,
        flex: "none",
        borderRadius: "50%",
        background: "var(--ds-primary-100)",
        color: "var(--ds-primary)",
        display: "grid",
        placeItems: "center",
        fontWeight: 800,
        fontSize: "var(--text-xs)",
      }}
    >
      {email ? initials(email) : "?"}
    </span>
  );
}

/**
 * Closes a pop-up on a tap/click outside `ref`, when the focus moves outside it (Tab past the
 * last item), or on Escape. pointerdown, not mousedown: iOS Safari sends no mousedown for a tap
 * on a non-clickable area. onEscape: focus back on the opener.
 */
function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>, onEscape?: () => void) {
  useEffect(() => {
    if (!open) return;
    const outside = (target: EventTarget | null) => !!ref.current && target instanceof Node && !ref.current.contains(target);
    const onDown = (e: PointerEvent) => {
      if (outside(e.target)) close();
    };
    const onFocusIn = (e: FocusEvent) => {
      if (outside(e.target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      onEscape?.();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close, ref, onEscape]);
}

// A plain disclosure like the More menu (button with aria-expanded + a list), not role="menu":
// Tab moves through the items, Tab past the last one or Escape closes it (Escape puts the
// focus back on the account button).
function AccountMenu({ placement, onClose, staff, teacher }: { placement: "up" | "down"; onClose: () => void; staff: boolean; teacher: boolean }) {
  const { t } = useI18n();
  const logout = useLogout();
  return (
    <ul id={`account-menu-${placement}`} className={`app-menu app-menu-${placement}`} aria-label={t("nav.account")}>
      {/* Teachers and the owner only (SUB-001 P4; the API checks classes.manage per request). */}
      {teacher && (
        <li>
          <Link href="/teacher" className="navitem" onClick={onClose}>
            <Icon name="users" size="md" />
            <span>{t("nav.teacher")}</span>
          </Link>
        </li>
      )}
      {/* Owners and admins only (the API checks the role on every admin request anyway). */}
      {staff && (
        <li>
          <Link href="/admin" className="navitem" onClick={onClose}>
            <Icon name="admin" size="md" />
            <span>{t("nav.admin")}</span>
          </Link>
        </li>
      )}
      <li>
        <Link href="/settings" className="navitem" onClick={onClose}>
          <Icon name="settings" size="md" />
          <span>{t("nav.settings")}</span>
        </Link>
      </li>
      <li>
        <button type="button" className="navitem" onClick={logout}>
          <Icon name="logout" size="md" />
          <span>{t("nav.logout")}</span>
        </button>
      </li>
    </ul>
  );
}

/** Light / dark in one tap (the full choice, with System and Sun, is in Settings). */
function ThemeToggle() {
  const { t } = useI18n();
  const dark = useResolvedDark();
  const label = dark ? t("nav.toLight") : t("nav.toDark");
  return (
    <button type="button" className="app-iconbtn" onClick={() => setThemeMode(dark ? "light" : "dark")} aria-label={label} title={label}>
      <Icon name={dark ? "light" : "dark"} size="md" />
    </button>
  );
}

// The page's content width as a CSS variable: .app-page (and the phone top bar) read it.
function pageWidth(width: number) {
  return { "--app-page": `${width}px` } as React.CSSProperties;
}

/**
 * Before the account is known: the same frame (sidebar, top bar, page blocks) in placeholder
 * form, so the page does not jump from a blank line to the full layout.
 */
function ShellSkeleton({ width }: { width: number }) {
  return (
    <Loading className="app-root">
      <aside className="app-sidebar" aria-hidden>
        <div style={{ padding: "20px 20px 8px", display: "flex", flexDirection: "column", gap: 10 }}>
          <Skeleton w={150} h={40} r="var(--ds-radius-lg)" />
          <Skeleton w={170} h={12} />
        </div>
        {/* Home, then each group: a label line and its pages (the same rows as the real nav). */}
        <div className="app-nav">
          {[null, ...NAV_GROUPS].map((g) => (
            <div key={g ?? "home"} className="app-nav-group">
              {g && (
                <div className="app-nav-label">
                  <Skeleton w={70} h={12} />
                </div>
              )}
              {NAV_ITEMS.filter((i) => i.group === g).map((item, i) => (
                <div key={item.key} className="navitem">
                  <Skeleton w={20} h={20} r="var(--ds-radius-sm)" />
                  <Skeleton w={80 + ((i * 23) % 40)} h={14} />
                </div>
              ))}
            </div>
          ))}
        </div>
      </aside>
      <div className="app-main" aria-hidden style={pageWidth(width)}>
        <header className="app-header">
          <div className="app-header-inner">
            <Skeleton w={140} h={24} />
            <Skeleton w={44} h={44} r="var(--ds-radius-lg)" />
          </div>
        </header>
        <div className="app-content">
          <div className="app-frame">
            <div className="app-page" style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
              <Skeleton w="min(360px, 80%)" h={16} />
              <Skeleton w="100%" h={180} r="var(--ds-radius-xl)" />
              <Skeleton w="100%" h={120} r="var(--ds-radius-xl)" />
            </div>
          </div>
        </div>
      </div>
    </Loading>
  );
}

/**
 * The signed-in layout. Wide screens: sidebar (logo, nav, account card) and a one-line top bar.
 * Phones (< 900px): top bar (logo, streak, theme, account) and bottom tabs.
 * width: the page's content width. Wide screens: the top bar and the content share one centred
 * 1120px frame (.app-header-inner / .app-frame) and narrower pages sit at its left edge, so the
 * title never moves and lines up with the subtitle and content. Pages must not centre
 * themselves (no margin: 0 auto on their wrapper).
 */
export function AppShell({ children, width = 1120 }: { children: React.ReactNode; width?: number }) {
  const pathname = usePathname();
  const router = useRouter();
  const user = useSessionStore((s) => s.user);
  const setUser = useSessionStore((s) => s.setUser);
  const { t, lang, setLang } = useI18n();
  const [menu, setMenu] = useState<"" | "up" | "down" | "more">("");
  // The language saved on the server could not load (its chunk failed): say why the page is not in it.
  const [langFailed, setLangFailed] = useState(false);
  const sideRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const accountUpBtnRef = useRef<HTMLButtonElement>(null);
  const accountDownBtnRef = useRef<HTMLButtonElement>(null);
  const closeMenu = () => setMenu("");
  // All three pop-ups are disclosures: Escape closes and puts the focus back on their button.
  useDismiss(menu === "up", closeMenu, sideRef, () => accountUpBtnRef.current?.focus());
  useDismiss(menu === "down", closeMenu, topRef, () => accountDownBtnRef.current?.focus());
  useDismiss(menu === "more", closeMenu, moreRef, () => moreBtnRef.current?.focus());
  // The More menu belongs to the phone tab bar: close it when the window grows past phone width
  // (globals.css also hides it there, so it never floats over the desktop layout).
  useEffect(() => {
    if (menu !== "more") return;
    const mq = window.matchMedia(PHONE_QUERY);
    const onChange = () => {
      if (!mq.matches) setMenu("");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [menu]);

  const { data, isError } = useQuery(meQuery);
  // A failed refetch (focus after sleep, network not back yet) keeps the last good user.
  const shell = shellState(data, isError);
  // The header chips and badge start with /auth/me, not after it (no waterfall): each answers
  // with a small endpoint. A signed-out visitor gets 401s; lib/http.ts refreshes once (shared by
  // the parallel calls) and then sends them to /login, and the shell shows its skeleton until
  // `me` arrives, so these errors never show.
  const progress = useQuery(progressHeaderQuery);
  const streak = progress.data?.streak ?? 0;
  const band = progress.data?.band30 ?? 0;
  // A failed request shows "—", never "No streak yet" (that would read as lost progress).
  const streakState = loadState(progress.data, progress.isError, streak);
  const bandState = loadState(progress.data, progress.isError, band);
  const review = useQuery(reviewCountQuery);
  const reviewDue = review.data?.dueCount ?? 0;

  useEffect(() => {
    if (data) setUser(data);
    // A homework link opened while signed out (CLS-002, Zalo) comes back after sign-in.
    if (shell === "signed-out") router.replace(keepAsNext(window.location.pathname) ? authPathWithNext("/login", window.location.pathname) : "/login");
  }, [data, shell, router, setUser]);

  // The language saved on the server wins (set on another device or at sign-up).
  const serverLang = data?.lang;
  useEffect(() => {
    if (!isLang(serverLang) || serverLang === lang) return;
    void setLang(serverLang).then((r) => setLangFailed(r === "failed"));
    // Only when the server value arrives or changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverLang]);

  if (shell !== "ready") {
    return <ShellSkeleton width={width} />;
  }

  const page = [...NAV_ITEMS, ...OTHER_PAGES].find((i) => pathname === i.href || pathname.startsWith(i.href + "/"))?.key;
  // One name per page: the title is the nav label (nav.<page>).
  const [pageTitle, pageSubtitle] = page ? [t(`nav.${page}`), t(`nav.sub.${page}`)] : ["", ""];
  const email = user?.email ?? "";
  const staff = isStaff(data?.role);
  const teacher = canTeach(data?.role);
  const streakLabel =
    streakState === "value" ? t("nav.streak", { n: streak }) : streakState === "failed" ? t("nav.streakUnknown") : t("nav.noStreak");
  const bandLabel =
    bandState === "value"
      ? t("nav.band30", { band: band.toFixed(1) })
      : bandState === "failed"
        ? t("nav.band30", { band: NO_DATA })
        : bandState === "loading"
          ? "\u00a0"
          : t("nav.noBand");
  const streakSkeletonW = "clamp(56px, 12vw, 140px)";

  const streakChip = streakState === "loading" ? (
    <Skeleton w={streakSkeletonW} h={36} r="var(--ds-radius-full)" />
  ) : (
    <span
      title={streakLabel}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        minHeight: 36,
        fontSize: "var(--text-sm)",
        fontWeight: 700,
        padding: "0 12px",
        borderRadius: 99,
        background: streak > 0 ? "var(--ds-primary-50)" : "var(--ds-surface-muted)",
        color: streak > 0 ? "var(--ds-text)" : "var(--ds-text-muted)",
        whiteSpace: "nowrap",
      }}
    >
      <span style={{ display: "inline-flex", color: streak > 0 ? "var(--ds-bolt)" : "inherit", animation: streak > 0 ? "bolt-flicker 1.2s ease-out 1" : undefined }}>
        <Icon name="streak" />
      </span>
      <span className="app-desktop-only" aria-hidden>
        {streakState === "failed" ? NO_DATA : streakLabel}
      </span>
      <span className="app-mobile-only" aria-hidden>
        {streakState === "failed" ? NO_DATA : streak}
      </span>
      {/* The name screen readers read (aria-label on a plain span is ignored by many of them;
          the visible "—" / bare number above is hidden from them instead). */}
      <span className="ds-sr-only">{streakLabel}</span>
    </span>
  );

  return (
    <div className="app-root">
      <a href="#main" className="ds-skip">
        {t("nav.skip")}
      </a>

      <aside className="app-sidebar">
        <div style={{ padding: "20px 20px 8px" }}>
          <Link href="/dashboard" aria-label={APP_NAME} style={{ color: "inherit", display: "inline-flex" }}>
            <Brand size={40} />
          </Link>
          <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", marginTop: 6 }}>{t("nav.tagline")}</div>
        </div>

        {/* Home, then the pages grouped by what the learner does. Each group is role="group"
            named by its visible label (not a heading: the page's h1 comes after the sidebar). */}
        <nav aria-label={t("nav.menu")} className="app-nav">
          {[null, ...NAV_GROUPS].map((g) => {
            const links = NAV_ITEMS.filter((i) => i.group === g).map((item) => (
              <Link key={item.key} href={item.href} className="navitem" aria-current={item.key === page ? "page" : undefined}>
                <Icon name={item.icon} size="md" />
                <span>{t(`nav.${item.key}`)}</span>
                {item.key === "review" && reviewDue > 0 && <Badge n={reviewDue} label={t("nav.reviewDue", { n: reviewDue })} />}
              </Link>
            ));
            if (!g) return <Fragment key="home">{links}</Fragment>;
            return (
              <div key={g} role="group" aria-labelledby={`nav-group-${g}`} className="app-nav-group">
                <div id={`nav-group-${g}`} className="app-nav-label">
                  {t(`nav.group.${g}`)}
                </div>
                {links}
              </div>
            );
          })}
        </nav>

        <div ref={sideRef} className="app-account" style={{ marginTop: "auto", padding: "12px", borderTop: "1px solid var(--ds-border-subtle)" }}>
          <button
            ref={accountUpBtnRef}
            type="button"
            className="app-account-card"
            aria-expanded={menu === "up"}
            aria-controls="account-menu-up"
            aria-label={t("nav.account")}
            onClick={() => setMenu(menu === "up" ? "" : "up")}
          >
            <Avatar email={email} />
            <span style={{ flex: 1, minWidth: 0, lineHeight: 1.3 }}>
              <span className="app-ellipsis" style={{ display: "block", fontWeight: 700, fontSize: "var(--text-sm)" }} title={email}>
                {email}
              </span>
              <span className="app-ellipsis" style={{ display: "block", fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
                {bandLabel}
              </span>
            </span>
            <Icon name={menu === "up" ? "chevronDown" : "chevronUp"} style={{ color: "var(--ds-text-muted)" }} />
          </button>
          {/* After the button in the DOM (Tab goes from the button into the list); CSS shows it above. */}
          {menu === "up" && <AccountMenu placement="up" onClose={closeMenu} staff={staff} teacher={teacher} />}
        </div>
      </aside>

      <div className="app-main" style={pageWidth(width)}>
        <header className="app-header">
          <div className="app-header-inner">
            <Link href="/dashboard" aria-label={APP_NAME} className="app-mobile-only" style={{ color: "inherit", minHeight: 44, alignItems: "center" }}>
              <Brand size={32} />
            </Link>
            <h1 className="app-desktop-only" style={{ margin: 0, font: "700 var(--text-xl)/1.2 var(--font-display)", color: "var(--ds-text)" }}>
              {pageTitle}
            </h1>
            <div ref={topRef} style={{ display: "flex", alignItems: "center", gap: 8, position: "relative" }}>
              {streakChip}
              <ThemeToggle />
              <button
                ref={accountDownBtnRef}
                type="button"
                className="app-iconbtn app-mobile-only"
                aria-expanded={menu === "down"}
                aria-controls="account-menu-down"
                aria-label={t("nav.account")}
                onClick={() => setMenu(menu === "down" ? "" : "down")}
              >
                <Icon name={menu === "down" ? "close" : "user"} size="md" />
              </button>
              {menu === "down" && <AccountMenu placement="down" onClose={closeMenu} staff={staff} teacher={teacher} />}
            </div>
          </div>
        </header>

        <main id="main" className="app-content" tabIndex={-1}>
          {/* One centred frame, as wide as the top bar; the page sits at its left edge, so the
              title, subtitle and content share one left edge on every page. */}
          <div className="app-frame">
            <div className="app-page">
              {page && (
                <div className="app-page-head">
                  <h1 className="app-mobile-only" style={{ margin: 0, font: "700 var(--text-xl)/1.25 var(--font-display)" }}>
                    {pageTitle}
                  </h1>
                  <p>{pageSubtitle}</p>
                </div>
              )}
              {langFailed && lang !== serverLang && (
                <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-danger)", lineHeight: 1.5 }}>
                  {t("common.languageLoadFailed")}
                </p>
              )}
              {data && page !== "upgrade" && <RenewalBanner />}
              {children}
            </div>
          </div>
        </main>
        {data && <UpgradeDialog />}
      </div>

      <div ref={moreRef}>
        <nav className="app-bottomnav" aria-label={t("nav.menu")}>
          {PHONE_TABS.map((item) => {
            const active = item.key === page;
            return (
              // The label is the page's one name (the same as the sidebar and the title); a two-word
              // name may wrap onto two lines (every word fits a tab at 320px: TAB_WORD_MAX_PX, lib/nav.ts).
              <Link key={item.key} href={item.href} aria-current={active ? "page" : undefined}>
                <Icon name={item.icon} size="md" />
                <span className="app-tab-label">{t(`nav.${item.key}`)}</span>
                {item.key === "review" && reviewDue > 0 && <Badge n={reviewDue} label={t("nav.reviewDue", { n: reviewDue })} small />}
              </Link>
            );
          })}
          <button
            ref={moreBtnRef}
            type="button"
            aria-expanded={menu === "more"}
            aria-controls="more-menu"
            title={t("nav.more")}
            data-active={PHONE_MORE.some((i) => i.key === page) || undefined}
            onClick={() => setMenu(menu === "more" ? "" : "more")}
          >
            <Icon name={menu === "more" ? "close" : "more"} size="md" />
            <span className="app-tab-label">{t("nav.short.more")}</span>
          </button>
        </nav>
        {menu === "more" && (
          // A plain disclosure (button with aria-expanded + a list of links), not role="menu":
          // Tab moves through the links, so no arrow-key handling is needed.
          <ul id="more-menu" className="app-menu app-menu-more" aria-label={t("nav.more")}>
            {PHONE_MORE.map((item) => (
              <li key={item.key}>
                <Link href={item.href} className="navitem" aria-current={item.key === page ? "page" : undefined} onClick={closeMenu}>
                  <Icon name={item.icon} size="md" />
                  <span>{t(`nav.${item.key}`)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
