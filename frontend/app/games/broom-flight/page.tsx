"use client";

import { GamePage } from "@/components/games/game-page";
import { BroomFlight } from "@/components/games/broom-flight";

export default function Page() {
  return <GamePage id="broom-flight" board={(deck) => <BroomFlight deck={deck} />} />;
}
