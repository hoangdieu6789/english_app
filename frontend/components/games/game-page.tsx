"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { Icon } from "@/components/icon";
import { useI18n } from "@/lib/i18n";
import { gameInfo } from "@/lib/games/catalog";
import { LEVELS } from "@/lib/games/level-climb";
import { fetchDeck, fetchLevel, gamesQuery, type GameDeck, type GameId } from "@/lib/games-api";
import { GameFrame } from "./game-frame";

/**
 * One game's page: title, then the shared frame with the game's board. Each route passes its
 * own board (app/games/<id>/page.tsx), so a game page only downloads the code of its game.
 */
export function GamePage({ id, board }: { id: GameId; board: (deck: GameDeck) => React.ReactNode }) {
  const { t } = useI18n();
  const info = gameInfo(id);
  const { data } = useQuery(gamesQuery);
  const best = data?.bests.find((b) => b.game === id)?.best;
  return (
    <AppShell width={960}>
      <div className="fade" style={{ display: "grid", gap: 16 }}>
        <Link href="/games" className="ds-back">
          <Icon name="back" />
          <span>{t("nav.backTo")} {t("nav.games")}</span>
        </Link>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="game-tile-icon" aria-hidden>
            <Icon name={info.icon} size="lg" />
          </span>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: 0, font: "800 var(--text-xl)/1.2 var(--font-display)" }}>{t(info.name)}</h2>
            <p style={{ margin: 0, color: "var(--ds-text-secondary)", fontSize: "var(--text-sm)" }}>{t(info.desc, { levels: data?.levels ?? LEVELS })}</p>
          </div>
        </div>
        <GameFrame game={id} howTo={info.howTo} best={best} myWords={data?.myWords} load={(deck) => (id === "level-climb" || !deck ? fetchLevel() : fetchDeck(deck))}>
          {board}
        </GameFrame>
      </div>
    </AppShell>
  );
}
