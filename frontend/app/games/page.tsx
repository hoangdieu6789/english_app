"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { Icon } from "@/components/icon";
import { useI18n } from "@/lib/i18n";
import { GAMES } from "@/lib/games/catalog";
import { gamesQuery } from "@/lib/games-api";
import { LEVELS } from "@/lib/games/level-climb";
import { loadState, NO_DATA } from "@/lib/load-state";
import { ErrorState } from "@/components/error-state";
import { queryView } from "@/lib/query-state";
import { Loading, Skeleton } from "@/components/skeleton";

// Games hub: the vocab level (Level Climb) and one card per game that is built.
export default function GamesPage() {
  const { t } = useI18n();
  const games = useQuery(gamesQuery);
  const { data } = games;
  const view = queryView(games);
  // A failed request shows "—", never "Not yet / Find my floor" (returning players have a floor).
  // view.failed (not isError) so the floor keeps "—" while "Try again" runs.
  const level = loadState(data, view.failed, data?.level);
  const levels = data?.levels ?? LEVELS;
  return (
    <AppShell>
      <div className="fade" style={{ display: "grid", gap: 20 }}>
        <div className="ds-card game-level-card">
          <span className="game-tile-icon" aria-hidden>
            <Icon name="gameClimb" size="lg" />
          </span>
          {/* flex-basis lets the button wrap under the text on phones instead of squeezing it */}
          <div style={{ minWidth: 0, flex: "1 1 14rem" }}>
            <div className="ds-eyebrow" style={{ color: "var(--ds-text-muted)" }}>
              {t("games.hub.levelTitle")}
            </div>
            {view.loading ? (
              <Loading style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
                <Skeleton w={160} h={28} />
                <Skeleton w="100%" h={8} r="var(--ds-radius-full)" />
                <Skeleton w="70%" h={16} />
              </Loading>
            ) : level === "failed" ? (
              <div style={{ font: "800 var(--text-2xl)/1.2 var(--font-display)" }}>
                <span aria-hidden="true">{NO_DATA}</span>
                <span className="ds-sr-only">{t("games.hub.levelUnknown")}</span>
              </div>
            ) : data && level === "value" ? (
              <>
                <div style={{ font: "800 var(--text-2xl)/1.2 var(--font-display)" }}>{t("games.climb.level", { n: data.level, total: data.levels })}</div>
                <div className="game-ladder-track" aria-hidden style={{ margin: "6px 0" }}>
                  <span style={{ width: `${(data.level / data.levels) * 100}%` }} />
                </div>
                <div style={{ color: "var(--ds-text-secondary)" }}>{t("games.hub.levelBand", { band: data.levelBand.toFixed(1) })}</div>
              </>
            ) : (
              <div style={{ color: "var(--ds-text-secondary)" }}>{t("games.hub.noLevel")}</div>
            )}
          </div>
          <Link href="/games/level-climb" className="ds-btn">
            {t(level === "value" ? "games.hub.climbOn" : level === "empty" ? "games.hub.findLevel" : "games.hub.openTower")} <Icon name="next" size="sm" />
          </Link>
        </div>

        {view.failed && (
          <div className="ds-card">
            <ErrorState compact message={t("games.err.load")} onRetry={() => void games.refetch()} retrying={view.retrying} />
          </div>
        )}

        <div>
          <h2 style={{ margin: "0 0 4px", font: "800 var(--text-xl)/1.2 var(--font-display)" }}>{t("games.hub.title")}</h2>
          <p style={{ margin: 0, color: "var(--ds-text-secondary)" }}>{data ? t("games.hub.subtitle", { n: data.myWords }) : t("games.hub.subtitleNoCount")}</p>
        </div>
        <div className="game-grid">
          {GAMES.map((g) => {
            const best = data?.bests.find((b) => b.game === g.id);
            return (
              <Link key={g.id} href={`/games/${g.id}`} className="ds-card game-card">
                <span className="game-tile-icon" aria-hidden>
                  <Icon name={g.icon} size="lg" />
                </span>
                <span style={{ display: "grid", gap: 4, minWidth: 0 }}>
                  <span style={{ font: "800 var(--text-lg)/1.2 var(--font-display)", color: "var(--ds-text)" }}>{t(g.name)}</span>
                  <span style={{ color: "var(--ds-text-secondary)", fontSize: "var(--text-sm)" }}>{t(g.desc, { levels })}</span>
                  <span style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
                    <span className="game-chip">{t(g.skill)}</span>
                    {best && best.plays > 0 && (
                      <span className="game-chip">
                        <Icon name="best" size="sm" /> {g.id === "level-climb" ? t("games.hub.plays", { n: best.plays }) : t("games.end.best", { n: best.best })}
                      </span>
                    )}
                  </span>
                </span>
                <Icon name="chevronRight" size="md" style={{ marginLeft: "auto", color: "var(--ds-text-muted)", flex: "none" }} />
              </Link>
            );
          })}
        </div>
      </div>
    </AppShell>
  );
}
