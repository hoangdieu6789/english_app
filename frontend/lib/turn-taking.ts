// End-of-turn detection for the live examiner (hands-free Part 1 / Part 3): decides from the
// mic's block levels (RMS 0-1 of each ~85 ms block, see WavRecorder's onBlock) when the learner
// has started to speak and when they have finished. Pure code, no browser APIs, so
// scripts/turn-taking.test.mjs checks it in Node (also with the levels of real recordings).
//
// The rules (the same "stands out from the room" idea as hasSpeech in lib/audio-gain.ts):
// - Every block since the mic went live is kept. The room level is a low percentile
//   (ROOM_PERCENTILE) of the blocks of the last ROOM_WINDOW_SECONDS, so one dip between two
//   syllables is not taken as the room for long when the learner is already talking as the mic
//   goes live. Before the turn starts the room follows that window (down and up). After the
//   start it still follows it down at once, but up only when the estimate is ROOM_JUMP times
//   the lowest room since the start (a fan or the browser's AGC turning the noise up): the
//   window also fills with the learner's own soft speech, and a room that crept up with it
//   would count quieter phrases as silence and cut a long fluent answer.
// - When the room goes down, the kept blocks are checked again with the new thresholds: a start
//   that was missed is found afterwards, and the silence counts from the last block that is
//   speech by the new threshold.
// - Start: a block is speech when it is at least SPEECH_OVER_ROOM times the room (and above
//   SPEECH_MIN_RMS). The turn starts after minSpeechSeconds (~0.25 s) of sound in a run of blocks
//   near that level, with at least 2 over it: one cough, click or knock does not start it. The
//   sound time of a run is measured by energy (a block at half the run's loudest level or more
//   counts whole, a quieter one in part), because a short cough that starts at the end of one
//   block and ends early in the third touches 3 blocks in a quiet room.
// - Continue (hysteresis): after the start a block is speech at a lower level, CONTINUE_OVER_ROOM
//   times the room or CONTINUE_SHARE of the turn's loudest block, without the SPEECH_MIN_RMS
//   floor, so a quiet voice is not cut in the middle of the answer.
// - The turn ends silenceSeconds (2 s) after the last speech block, or earlySilenceSeconds (3 s)
//   while the learner has spoken for less than earlySpeechSeconds (3 s) in this turn, so a
//   thinking pause right after the first words is allowed. A shorter pause never ends it.
//   Before any speech it never ends by silence: after noSpeechSeconds (8 s) with no speech it
//   ends as "no-speech" (the caller still checks the audio, and says "We can't hear you" when
//   it is silent).
// - hold() ("I'm still thinking") gives this turn holdSeconds more silence, also before the
//   first word.
// - maxSeconds (55 s, the Azure short-audio limit) ends the turn in any case.

export type TurnPhase = "waiting" | "speaking" | "pause" | "ended";
export type TurnEnd = "silence" | "no-speech" | "max";

export type TurnOptions = {
  /** Quiet time after speech that ends the turn. */
  silenceSeconds: number;
  /** Quiet time that ends the turn while the learner has spoken less than earlySpeechSeconds. */
  earlySilenceSeconds: number;
  /** Speech time (start to the last speech block) after which silenceSeconds is used. */
  earlySpeechSeconds: number;
  /** No speech at all for this long: the turn ends as "no-speech". */
  noSpeechSeconds: number;
  /** The turn ends here in any case. */
  maxSeconds: number;
  /** Speech this long (blocks in a row) starts the turn. */
  minSpeechSeconds: number;
  /** Extra silence one hold() gives. */
  holdSeconds: number;
  /** "pause" is shown (instead of "speaking") after this much silence. */
  pauseShowSeconds: number;
};

export const DEFAULT_TURN_OPTIONS: TurnOptions = {
  silenceSeconds: 2,
  earlySilenceSeconds: 3,
  earlySpeechSeconds: 3,
  noSpeechSeconds: 8,
  maxSeconds: 55,
  minSpeechSeconds: 0.25,
  holdSeconds: 5,
  pauseShowSeconds: 0.8,
};

// At most this much silence, however often hold() is pressed.
export const MAX_SILENCE_SECONDS = 20;

const SPEECH_MIN_RMS = 0.0008; // -62 dBFS, as in audio-gain.ts (start only)
const SPEECH_OVER_ROOM = 2.5; // 8 dB over the room (start)
const NEAR_SHARE = 0.7; // speech dips between syllables but stays near the threshold
const CONTINUE_OVER_ROOM = 1.8; // 5 dB over the room (after the start)
const CONTINUE_SHARE = 0.25; // or a quarter of the turn's loudest block
const ROOM_PERCENTILE = 0.05;
const ROOM_WINDOW_SECONDS = 10;
// After the start the room rises only on a jump this big (see push()).
const ROOM_JUMP = 1.5;
// The floor for ROOM_JUMP ignores this much audio after the mic went live (a mic fading in).
const FLOOR_SKIP_SECONDS = 0.5;
const START_GAP_SECONDS = 0.35;
const DIGITAL_SILENCE = 1e-6; // a mic that is still starting, not the room
const EPS = 1e-6;

export type TurnState = {
  phase: TurnPhase;
  end: TurnEnd | null;
  /** Seconds of audio since the mic went live. */
  elapsed: number;
  heardSpeech: boolean;
  /** When the speech started (seconds since live; null before speech). */
  speechStart: number | null;
  /** Seconds of silence since the last speech block (0 before speech). */
  silence: number;
  /** Silence that ends the turn now (silenceSeconds or earlySilenceSeconds, plus holds). */
  silenceLimit: number;
  /** When the turn ends with no speech (noSpeechSeconds plus holds). */
  noSpeechLimit: number;
  holds: number;
  room: number | null;
  /** Level that starts the turn. */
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

type Block = { rms: number; seconds: number; start: number; live: boolean };

export class TurnDetector {
  private opts: TurnOptions;
  private elapsed = 0;
  private blocks: Block[] = [];
  private room: number | null = null;
  // Lowest room since the turn started (the base for ROOM_JUMP).
  private floorRoom: number | null = null;
  // When the first live block began (s since the mic opened).
  private firstLive = Infinity;
  // Index of the first block of the run that started the turn (null before; never unset).
  private startIndex: number | null = null;
  // The first block of the answer (startIndex or a little before it).
  private firstIndex = 0;
  // After the start: the end (s since live) of the last speech block, and the loudest block.
  private lastSpeechEnd = 0;
  private loudest = 0;
  private holds = 0;
  private endReason: TurnEnd | null = null;

  constructor(opts: Partial<TurnOptions> = {}) {
    this.opts = { ...DEFAULT_TURN_OPTIONS, ...opts };
  }

  private get threshold(): number {
    return Math.max(SPEECH_MIN_RMS, (this.room ?? 0) * SPEECH_OVER_ROOM);
  }

  private get continueThreshold(): number {
    return Math.max((this.room ?? 0) * CONTINUE_OVER_ROOM, this.loudest * CONTINUE_SHARE, DIGITAL_SILENCE);
  }

  private get speechStart(): number | null {
    return this.startIndex == null ? null : this.blocks[this.firstIndex].start;
  }

  private get silence(): number {
    return this.startIndex == null ? 0 : Math.max(0, this.elapsed - this.lastSpeechEnd);
  }

  private get silenceLimit(): number {
    const start = this.speechStart;
    const spoken = start == null ? 0 : this.lastSpeechEnd - start;
    const { silenceSeconds, earlySilenceSeconds, earlySpeechSeconds, holdSeconds } = this.opts;
    const base = spoken < earlySpeechSeconds - EPS ? Math.max(silenceSeconds, earlySilenceSeconds) : silenceSeconds;
    return Math.min(MAX_SILENCE_SECONDS, base + this.holds * holdSeconds);
  }

  private get noSpeechLimit(): number {
    return Math.min(this.opts.maxSeconds, this.opts.noSpeechSeconds + this.holds * this.opts.holdSeconds);
  }

  /** "I'm still thinking": more silence for the rest of this turn. */
  hold(): TurnState {
    if (!this.endReason) this.holds++;
    return this.state;
  }

  /** Is there a live block under `level` in the first FLOOR_SKIP_SECONDS after the mic went live
   * (the sign of a mic fading in)? */
  private fadeLow(level: number): boolean {
    for (const b of this.blocks) {
      if (b.start >= this.firstLive + FLOOR_SKIP_SECONDS - EPS) break;
      if (b.live && b.rms < level) return true;
    }
    return false;
  }

  /** Room level: a low percentile of the live blocks of the last ROOM_WINDOW_SECONDS (and, with
   * `skip`, not from the first `skip` seconds after the first live block). */
  private roomEstimate(skip = 0): number | null {
    const from = Math.max(this.elapsed - ROOM_WINDOW_SECONDS - EPS, skip > 0 ? this.firstLive + skip - EPS : -Infinity);
    const levels: number[] = [];
    for (let i = this.blocks.length - 1; i >= 0 && this.blocks[i].start >= from; i--) {
      if (this.blocks[i].live) levels.push(this.blocks[i].rms);
    }
    if (!levels.length) return null;
    levels.sort((a, b) => a - b);
    const k = Math.floor((levels.length - 1) * ROOM_PERCENTILE);
    // Early on (under ~1.7 s) k is 0, the single lowest block: one outlier (a first block that is
    // partly digital silence, a mic fading in) would set the room far too low. Use the 2nd-lowest.
    return levels[levels.length >= 3 && k === 0 ? 1 : k];
  }

  /** The first block of a start run in the kept blocks (current threshold), or null. */
  private findStart(): number | null {
    const threshold = this.threshold;
    let run: { rms: number; seconds: number }[] = [];
    let runStart = 0;
    let strong = 0;
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i];
      if (b.live && b.rms >= threshold * NEAR_SHARE) {
        if (!run.length) runStart = i;
        run.push(b);
        if (b.rms >= threshold) strong++;
      } else {
        run = [];
        strong = 0;
      }
      if (strong >= 2 && soundSeconds(run) >= this.opts.minSpeechSeconds - EPS) return runStart;
    }
    return null;
  }

  /** After the start, block i is speech when it is over the continue level and so is a block
   * next to it, or it is over the start threshold (one noise block over the lower level does
   * not count). */
  private isSpeech(i: number, cont: number, threshold: number): boolean {
    const over = (k: number) => k >= 0 && k < this.blocks.length && this.blocks[k].live && this.blocks[k].rms >= cont;
    return over(i) && (this.blocks[i].rms >= threshold || over(i - 1) || over(i + 1));
  }

  /** After the start: the loudest block, the first block of the answer and the end of the last
   * speech block, all from the kept blocks with the current room. */
  private scanSpeech() {
    const from = this.startIndex!;
    this.loudest = 0;
    for (let i = from; i < this.blocks.length; i++) if (this.blocks[i].live) this.loudest = Math.max(this.loudest, this.blocks[i].rms);
    const cont = this.continueThreshold;
    const threshold = this.threshold;
    // The answer may have begun a little before the run that started the turn (a soft first
    // word): go back over speech blocks, across gaps up to START_GAP_SECONDS.
    this.firstIndex = from;
    let gap = 0;
    for (let i = from - 1; i >= 0 && gap <= START_GAP_SECONDS + EPS; i--) {
      if (this.isSpeech(i, cont, threshold)) {
        this.firstIndex = i;
        gap = 0;
      } else gap += this.blocks[i].seconds;
    }
    this.lastSpeechEnd = this.blocks[from].start + this.blocks[from].seconds;
    for (let i = this.blocks.length - 1; i >= from; i--) {
      if (this.isSpeech(i, cont, threshold)) {
        this.lastSpeechEnd = this.blocks[i].start + this.blocks[i].seconds;
        break;
      }
    }
  }

  /** Adds one block (RMS 0-1, `seconds` long) and returns the state after it. */
  push(rms: number, seconds: number): TurnState {
    if (this.endReason) return this.state;
    const level = Number.isFinite(rms) && rms > 0 ? rms : 0;
    const live = level > DIGITAL_SILENCE;
    if (live && this.firstLive === Infinity) this.firstLive = this.elapsed;
    this.blocks.push({ rms: level, seconds, start: this.elapsed, live });
    this.elapsed += seconds;

    // The room follows its estimate before the start. After the start it follows it down at once,
    // but up only on a clear jump (a fan or AC turning on: >= ROOM_JUMP x): a learner who talks
    // fluently for 10 s+ slowly fills the window with soft speech, and a creeping room would then
    // count their quieter phrases as silence and cut them off mid-answer.
    const estimate = this.roomEstimate();
    if (estimate != null) {
      const room = this.room;
      // The jump is measured from the lowest room since the start, not from the current room: a
      // fan's noise enters the window in steps, and after a first partial step the rest would be
      // under 1.5x of the raised room, leaving it stuck under the noise (turn held to 55 s).
      // The floor skips the first FLOOR_SKIP_SECONDS after the mic went live: a mic fading in
      // leaves a few very low blocks there, and a floor stuck at that level would let the room
      // creep up with the learner's own soft speech again (long answers cut).
      if (this.startIndex != null) {
        const e2 = this.roomEstimate(FLOOR_SKIP_SECONDS) ?? estimate;
        this.floorRoom = Math.min(this.floorRoom ?? e2, e2);
      }
      const floor = this.floorRoom;
      if (room == null || this.startIndex == null || floor == null || estimate <= room || estimate >= floor * ROOM_JUMP) this.room = estimate;
      // A mic fading in can leave the room (set before the start) far under the floor, and it
      // would never rise again. If clean room was heard after the fade, before the start, the
      // floor is that room: lift the room to it. Only when there really was a fade (a block under
      // floor / ROOM_JUMP in the first FLOOR_SKIP_SECONDS), so normal turns are left as they are.
      else if (floor != null && this.room != null && this.room < floor && this.startIndex != null && this.fadeLow(floor / ROOM_JUMP) &&
        this.blocks[this.startIndex].start >= this.firstLive + FLOOR_SKIP_SECONDS + 0.25) this.room = Math.min(estimate, floor);
    }

    // All kept blocks are checked again each time (at most ~650 in 55 s): when the room goes
    // down, a start that was missed is found and the silence counts from the new last speech.
    if (this.startIndex == null) this.startIndex = this.findStart();
    if (this.startIndex != null) this.scanSpeech();
    else if (this.elapsed >= this.noSpeechLimit - EPS) this.endReason = "no-speech";
    if (this.startIndex != null && !this.endReason && this.silence >= this.silenceLimit - EPS) this.endReason = "silence";
    if (!this.endReason && this.elapsed >= this.opts.maxSeconds - EPS) this.endReason = this.startIndex != null ? "max" : "no-speech";
    return this.state;
  }

  get state(): TurnState {
    const silence = this.silence;
    const heard = this.startIndex != null;
    const phase: TurnPhase = this.endReason ? "ended" : !heard ? "waiting" : silence >= this.opts.pauseShowSeconds - EPS ? "pause" : "speaking";
    return {
      phase,
      end: this.endReason,
      elapsed: this.elapsed,
      heardSpeech: heard,
      speechStart: this.speechStart,
      silence,
      silenceLimit: this.silenceLimit,
      noSpeechLimit: this.noSpeechLimit,
      holds: this.holds,
      room: this.room,
      threshold: this.threshold,
    };
  }
}
