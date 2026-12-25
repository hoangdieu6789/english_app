"use client";

import { GamePage } from "@/components/games/game-page";
import { WordMatch } from "@/components/games/word-match";

export default function Page() {
  return <GamePage id="word-match" board={(deck) => <WordMatch deck={deck} />} />;
}
