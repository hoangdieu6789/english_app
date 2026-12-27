// When the backend can't make Azure clips, the app uses the browser voice for a while instead
// of asking again for every chunk. A failure (Azure down, TTS off) pauses for a minute; the
// daily TTS limit (429) pauses for 15 minutes: new clips only come back the next day, and
// cached clips are asked for again after the pause.

export const TTS_ERROR_PAUSE_MS = 60_000;
export const TTS_LIMIT_PAUSE_MS = 15 * 60_000;

/** How long to use the browser voice after a failed clip with this HTTP status. */
export function ttsPauseMs(status: number | undefined): number {
  return status === 429 ? TTS_LIMIT_PAUSE_MS : TTS_ERROR_PAUSE_MS;
}

/** The status of an error from errorFrom (undefined for other errors). */
export function errorStatus(e: unknown): number | undefined {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : undefined;
}

export type TtsPause = { mark(ms: number): void; isDown(): boolean };

/** A pause that a shorter mark never shortens (a 1-minute failure after a 429 keeps 15 minutes). */
export function createTtsPause(now: () => number = Date.now): TtsPause {
  let until = 0;
  return {
    mark(ms) {
      until = Math.max(until, now() + ms);
    },
    isDown() {
      return now() < until;
    },
  };
}
