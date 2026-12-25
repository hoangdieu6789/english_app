"use client";

import { GamePage } from "@/components/games/game-page";
import { BubblePop } from "@/components/games/bubble-pop";

export default function Page() {
  return <GamePage id="bubble-pop" board={(deck) => <BubblePop deck={deck} />} />;
}
