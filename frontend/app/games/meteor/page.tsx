"use client";

import { GamePage } from "@/components/games/game-page";
import { Meteor } from "@/components/games/meteor";

export default function Page() {
  return <GamePage id="meteor" board={(deck) => <Meteor deck={deck} />} />;
}
