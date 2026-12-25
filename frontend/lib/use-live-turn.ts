"use client";

// One hands-free answer for the live examiner: the mic records like useRecorder, and the turn
// ends by itself when the learner has spoken and then stays quiet (lib/turn-taking.ts), or at
// MAX_ANSWER_SECONDS. "Hold on" gives more silence for this turn, "Done" ends it early.
// Every end goes the same way as "Done": the recording is stopped and hasSpeech (in the
// recorder) decides. A recording with speech is sent, even if the detector heard none (e.g. a
// very quiet voice); a silent one is never sent: noSpeech turns true (the caller shows "We
// can't hear you" with a retry).

import { useEffect, useRef, useState } from "react";
import { MAX_ANSWER_SECONDS, useRecorder } from "@/lib/use-recorder";
import { SilentRecordingError } from "@/lib/wav-recorder";
import { DEFAULT_TURN_OPTIONS, TurnDetector, type TurnOptions, type TurnPhase } from "@/lib/turn-taking";

export type LiveTurn = ReturnType<typeof useLiveTurn>;

export function useLiveTurn(opts: {
  onAnswer: (wav: Blob) => void;
  onError: (err: Error) => void;
  /** The recording was silent (nothing is sent). */
  onNoSpeech?: () => void;
  turn?: Partial<TurnOptions>;
}) {
  const cb = useRef(opts);
  useEffect(() => {
    cb.current = opts;
  });
  const detector = useRef<TurnDetector | null>(null);
  // The turn has ended (by itself, Done or cancel): late blocks and a second end are ignored.
  const ended = useRef(true);
  const [phase, setPhase] = useState<TurnPhase>("waiting");
  const phaseRef = useRef<TurnPhase>("waiting");
  const [holds, setHolds] = useState(0);
  const [noSpeech, setNoSpeech] = useState(false);
  // The silence that ends the turn now (for the "pause" hint).
  const [silenceLimit, setSilenceLimit] = useState(DEFAULT_TURN_OPTIONS.silenceSeconds);
  const silenceLimitRef = useRef(silenceLimit);

  function showNoSpeech() {
    setNoSpeech(true);
    cb.current.onNoSpeech?.();
  }

  const rec = useRecorder(
    MAX_ANSWER_SECONDS,
    (wav) => {
      ended.current = true;
      cb.current.onAnswer(wav);
    },
    (err) => {
      ended.current = true;
      if (err instanceof SilentRecordingError) showNoSpeech();
      else cb.current.onError(err);
    },
  );
  const recRef = useRef(rec);
  useEffect(() => {
    recRef.current = rec;
  });

  function setPhaseOnce(p: TurnPhase) {
    if (phaseRef.current === p) return;
    phaseRef.current = p;
    setPhase(p);
  }

  /** Ends the turn now: sends what was said, or reports no speech (a silent recording). */
  function done() {
    if (ended.current) return;
    ended.current = true;
    detector.current = null;
    setPhaseOnce("ended");
    let wav: Blob | null;
    try {
      wav = recRef.current.stop();
    } catch (err) {
      if (err instanceof SilentRecordingError) showNoSpeech();
      else cb.current.onError(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    if (wav) cb.current.onAnswer(wav);
  }

  function onBlock(rms: number, seconds: number) {
    const d = detector.current;
    if (!d || ended.current) return;
    const s = d.push(rms, seconds);
    setPhaseOnce(s.phase);
    if (s.silenceLimit !== silenceLimitRef.current) {
      silenceLimitRef.current = s.silenceLimit;
      setSilenceLimit(s.silenceLimit);
    }
    if (!s.end) return;
    // Every end (silence, max, or no speech heard) is handled like Done: hasSpeech decides
    // whether the audio is sent. No more blocks for this turn.
    detector.current = null;
    // Not inside the audio callback: stop() disconnects the node that is calling us.
    setTimeout(done, 0);
  }

  /** Opens the mic for a new turn (same errors as useRecorder.start). false: not started
   * (cancelled while opening, or already recording). */
  async function start(context?: AudioContext | null): Promise<boolean> {
    const d = new TurnDetector(cb.current.turn);
    detector.current = d;
    ended.current = false;
    phaseRef.current = "waiting";
    setPhase("waiting");
    setHolds(0);
    setNoSpeech(false);
    silenceLimitRef.current = d.state.silenceLimit;
    setSilenceLimit(d.state.silenceLimit);
    let started = false;
    try {
      started = await rec.start({ context, onBlock });
    } finally {
      if (!started) ended.current = true;
    }
    return started;
  }

  /** "I'm still thinking": more silence before the turn ends. */
  function hold() {
    if (ended.current || !detector.current) return;
    const s = detector.current.hold();
    setHolds(s.holds);
    silenceLimitRef.current = s.silenceLimit;
    setSilenceLimit(s.silenceLimit);
  }

  function cancel() {
    ended.current = true;
    detector.current = null;
    rec.cancel();
  }

  /** Stops and returns the recording without calling onAnswer (e.g. "End the test"). Throws
   * like useRecorder.stop (a silent recording). */
  function stop(): Blob | null {
    ended.current = true;
    detector.current = null;
    return recRef.current.stop();
  }

  return { state: rec.state, starting: rec.starting, secs: rec.secs, level: rec.level, phase, holds, silenceLimit, noSpeech, start, done, hold, cancel, stop, clearNoSpeech: () => setNoSpeech(false) };
}
