// End-of-turn detection for the live examiner (hands-free Part 1 / Part 3): decides from the
// mic's block levels (RMS 0-1 of each ~85 ms block, see WavRecorder's onBlock) when the learner
// has started to speak and when they have finished. Pure code, no browser APIs, so
// scripts/turn-taking.test.mjs checks it in Node.
//
// The rules (the same "stands out from the room" idea as hasSpeech in lib/audio-gain.ts):
// - The room level is the quietest block of the first ROOM_SECONDS after the mic is live, and it
//   keeps adapting: down quickly to a quieter block, up slowly while nobody speaks.
// - A block is speech when it is at least SPEECH_OVER_ROOM times the room (and above
//   SPEECH_MIN_RMS). The turn starts after minSpeechSeconds (~0.25 s) of sound in a run of blocks
//   near that level, with at least 2 over it: one cough, click or knock does not start it. The
//   sound time of a run is measured by energy (a block at half the run's loudest level or more
//   counts whole, a quieter one in part), because a short cough that starts at the end of one
//   block and ends early in the third touches 3 blocks in a quiet room.
// - The turn ends silenceSeconds (1.5 s) after the last speech block. A shorter pause inside a
//   sentence never ends it. Before any speech it never ends by silence: after noSpeechSeconds
//   (8 s) with no speech it ends as "no-speech" (the caller says "We can't hear you" and does not
//   send a silent clip).
// - hold() ("I'm still thinking") gives this turn HOLD_SECONDS more silence, also before the
//   first word.
// - maxSeconds (55 s, the Azure short-audio limit) ends the turn in any case.

export type TurnPhase = "waiting" | "speaking" | "pause" | "ended";
export type TurnEnd = "silence" | "no-speech" | "max";

export type TurnOptions = {
  /** Quiet time after speech that ends the turn. */
  silenceSeconds: number;
  /** No speech at all for this long: the turn ends as "no-speech". */
  noSpeechSeconds: number;
  /** The turn ends here in any case. */
  maxSeconds: number;
  /** Speech this long (blocks in a row) starts the turn. */
  minSpeechSeconds: number;
  /** The room level is learned from the first blocks this long. */
  roomSeconds: number;
  /** Extra silence one hold() gives. */
  holdSeconds: number;
};

export const DEFAULT_TURN_OPTIONS: TurnOptions = {
  silenceSeconds: 1.5,
  noSpeechSeconds: 8,
  maxSeconds: 55,
  minSpeechSeconds: 0.25,
  roomSeconds: 0.5,
  holdSeconds: 5,
};

// At most this much silence, however often hold() is pressed.
export const MAX_SILENCE_SECONDS = 20;

const SPEECH_MIN_RMS = 0.0008; // -62 dBFS, as in audio-gain.ts
const SPEECH_OVER_ROOM = 2.5; // 8 dB over the room
const NEAR_SHARE = 0.7; // speech dips between syllables but stays near the threshold
const DIGITAL_SILENCE = 1e-6; // a mic that is still starting, not the room
const ROOM_DOWN = 0.3; // per block, towards a quieter block
const ROOM_UP = 0.02; // per block, towards a louder non-speech block (~4 s to follow)
// Shown as "pause" (instead of "speaking") after this much silence.
const PAUSE_SHOW_SECONDS = 0.3;
const EPS = 1e-6;

export type TurnState = {
  phase: TurnPhase;
  end: TurnEnd | null;
  /** Seconds of audio since the mic went live. */
  elapsed: number;
  heardSpeech: boolean;
  /** Seconds of silence since the last speech block (0 before speech). */
  silence: number;
  /** Silence that ends the turn now (silenceSeconds plus holds). */
  silenceLimit: number;
  /** When the turn ends with no speech (noSpeechSeconds plus holds). */
  noSpeechLimit: number;
  holds: number;
  room: number | null;
  threshold: number;
};

/** How long the sound in a run of blocks lasted: a block at half the run's loudest level or more
 * counts whole, a quieter one by its share of that energy (a block only partly filled by the
 * sound has a lower RMS). */
export function soundSeconds(run: readonly { rms: number; seconds: number }[]): number {
  const ref = Math.max(0, ...run.map((b) => b.rms)) * 0.5;
  if (!(ref > 0)) return 0;
  return run.reduce((sum, b) => sum + Math.min(1, (b.rms / ref) ** 2) * b.seconds, 0);
}

export class TurnDetector {
  private opts: TurnOptions;
  private elapsed = 0;
  private room: number | null = null;
  private heard = false;
  // Before the turn starts: the run of near-speech blocks in a row, and how many are over the
  // threshold.
  private run: { rms: number; seconds: number }[] = [];
  private strong = 0;
  private silence = 0;
  private holds = 0;
  private endReason: TurnEnd | null = null;

  constructor(opts: Partial<TurnOptions> = {}) {
    this.opts = { ...DEFAULT_TURN_OPTIONS, ...opts };
  }

  private get threshold(): number {
    return Math.max(SPEECH_MIN_RMS, (this.room ?? 0) * SPEECH_OVER_ROOM);
  }

  private get silenceLimit(): number {
    return Math.min(MAX_SILENCE_SECONDS, this.opts.silenceSeconds + this.holds * this.opts.holdSeconds);
  }

  private get noSpeechLimit(): number {
    return Math.min(this.opts.maxSeconds, this.opts.noSpeechSeconds + this.holds * this.opts.holdSeconds);
  }

  /** "I'm still thinking": more silence for the rest of this turn. */
  hold(): TurnState {
    if (!this.endReason) this.holds++;
    return this.state;
  }

  /** Adds one block (RMS 0-1, `seconds` long) and returns the state after it. */
  push(rms: number, seconds: number): TurnState {
    if (this.endReason) return this.state;
    const level = Number.isFinite(rms) && rms > 0 ? rms : 0;
    this.elapsed += seconds;
    const live = level > DIGITAL_SILENCE;

    // Room level: the quietest block while learning it, then adapt.
    if (live) {
      if (this.room == null || (this.elapsed <= this.opts.roomSeconds + EPS && level < this.room)) this.room = level;
      else if (level < this.room) this.room += (level - this.room) * ROOM_DOWN;
      else if (level < this.threshold * NEAR_SHARE) this.room += (level - this.room) * ROOM_UP;
    }
    const threshold = this.threshold;

    if (!this.heard) {
      if (live && level >= threshold * NEAR_SHARE) {
        this.run.push({ rms: level, seconds });
        if (level >= threshold) this.strong++;
      } else {
        this.run = [];
        this.strong = 0;
      }
      if (this.strong >= 2 && soundSeconds(this.run) >= this.opts.minSpeechSeconds - EPS) {
        this.heard = true;
        this.silence = 0;
      } else if (this.elapsed >= this.noSpeechLimit - EPS) {
        this.endReason = "no-speech";
      }
    } else if (live && level >= threshold) {
      this.silence = 0;
    } else {
      this.silence += seconds;
      if (this.silence >= this.silenceLimit - EPS) this.endReason = "silence";
    }
    if (!this.endReason && this.elapsed >= this.opts.maxSeconds - EPS) this.endReason = this.heard ? "max" : "no-speech";
    return this.state;
  }

  get state(): TurnState {
    const phase: TurnPhase = this.endReason ? "ended" : !this.heard ? "waiting" : this.silence >= PAUSE_SHOW_SECONDS ? "pause" : "speaking";
    return {
      phase,
      end: this.endReason,
      elapsed: this.elapsed,
      heardSpeech: this.heard,
      silence: this.silence,
      silenceLimit: this.silenceLimit,
      noSpeechLimit: this.noSpeechLimit,
      holds: this.holds,
      room: this.room,
      threshold: this.threshold,
    };
  }
}
