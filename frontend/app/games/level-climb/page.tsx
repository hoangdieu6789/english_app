"use client";

import { GamePage } from "@/components/games/game-page";
import { LevelClimb } from "@/components/games/level-climb";
import type { LevelDeck } from "@/lib/games-api";

export default function Page() {
  return <GamePage id="level-climb" board={(deck) => <LevelClimb deck={deck as LevelDeck} />} />;
}
