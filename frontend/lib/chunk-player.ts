// "Listen and repeat, chunk by chunk": plays each thought group, leaves time to say it back,
// then plays the whole text. Speaking and waiting are passed in, so the order and stopping can
// be tested in Node (scripts/chunking.test.mjs); the page passes the browser TTS. No imports, so
// Node can load the file directly.

export type ChunkStep = { index: number; phase: "listen" | "repeat" } | { index: -1; phase: "whole" };

export type ChunkPlayerDeps = {
  speak: (text: string) => Promise<void>;
  wait: (ms: number) => Promise<void>;
  gapMs: (group: string) => number; // time to say a group back (chunking.ts repeatGapMs)
  onStep: (step: ChunkStep | null) => void; // null = finished or stopped
};

/** Starts playing; returns stop(). After stop() nothing more is spoken and onStep(null) runs once. */
export function playChunks(groups: string[], deps: ChunkPlayerDeps, opts: { whole?: boolean } = {}): () => void {
  let stopped = false;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    deps.onStep(null);
  };
  void (async () => {
    try {
      for (let i = 0; i < groups.length; i++) {
        if (stopped) return;
        deps.onStep({ index: i, phase: "listen" });
        await deps.speak(groups[i]);
        if (stopped) return;
        deps.onStep({ index: i, phase: "repeat" });
        await deps.wait(deps.gapMs(groups[i]));
      }
      if (opts.whole !== false && groups.length > 1 && !stopped) {
        deps.onStep({ index: -1, phase: "whole" });
        await deps.speak(groups.join(" "));
      }
    } catch {
      // speech failed (no voice, page hidden): just end
    } finally {
      finish();
    }
  })();
  return () => {
    stopped = true;
    finish();
  };
}

// The browser has ONE speech queue for the whole page. Whoever speaks owns it; new speech stops
// the current owner first, so two players (or a player and a "Listen" button) never talk over
// each other, and a player never skips ahead because someone else cancelled the queue.
let owner: (() => void) | null = null;

/** Makes `stop` the owner of the speech queue, stopping the previous owner. */
export function claimSpeech(stop: () => void): void {
  const prev = owner;
  owner = stop;
  if (prev && prev !== stop) prev();
}

/** Gives the queue up (only if `stop` still owns it). */
export function releaseSpeech(stop: () => void): void {
  if (owner === stop) owner = null;
}

/** Stops the current owner: other speech is about to start. */
export function interruptSpeech(): void {
  const prev = owner;
  owner = null;
  prev?.();
}
