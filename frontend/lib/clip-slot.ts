// One clip at a time (no DOM here, so node tests can run it: scripts/clip-slot.test.mjs).
// Every new request takes a turn: the clip playing stops at once, and a slow earlier request
// that finishes later sees its turn is over and does not play over the newer clip.

/** Anything that can be stopped: an HTMLAudioElement in the browser, a fake in tests. */
export type Pausable = { pause(): void };

export type ClipTurn<C extends Pausable> = {
  /** True while no newer request (or stop) has come. */
  current(): boolean;
  /** Makes c the playing clip. A stale turn pauses c instead and returns false. */
  attach(c: C): boolean;
};

export type ClipSlot<C extends Pausable> = {
  /** Stops what is playing (and any clip still loading) and starts a new turn. With keepOwner the
   * onStop hook is skipped: a player that owns the speech queue plays its own next clip without
   * stopping itself. */
  take(opts?: { keepOwner?: boolean }): ClipTurn<C>;
  /** Stops what is playing; requests still loading will not play. */
  stop(): void;
};

/** onStop runs on every stop (for example to cancel the browser voice too). */
export function createClipSlot<C extends Pausable>(onStop?: () => void): ClipSlot<C> {
  let token = 0;
  let clip: C | null = null;
  function halt() {
    token++;
    const c = clip;
    clip = null;
    c?.pause();
  }
  function stop() {
    halt();
    onStop?.();
  }
  return {
    stop,
    take(opts) {
      if (opts?.keepOwner) halt();
      else stop();
      const mine = token;
      return {
        current: () => mine === token,
        attach(c) {
          if (mine !== token) {
            c.pause();
            return false;
          }
          clip = c;
          return true;
        },
      };
    },
  };
}
