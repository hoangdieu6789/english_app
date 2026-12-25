"use client";

// One hands-free answer for the live examiner: the mic records like useRecorder, and the turn
// ends by itself when the learner has spoken and then stays quiet (lib/turn-taking.ts), or at
// MAX_ANSWER_SECONDS. "Hold on" gives more silence for this turn, "Done" ends it early.
// A turn with no speech at all is never sent: noSpeech turns true (the caller shows "We can't
// hear you" with a retry).

import { useEffect, useRef, useState } from "react";
import { MAX_ANSWER_SECONDS, useRecorder } from "@/lib/use-recorder";
import { SilentRecordingError } from "@/lib/wav-recorder";
import { TurnDetector, type TurnOptions, type TurnPhase } from "@/lib/turn-taking";

export type LiveTurn = ReturnType<typeof useLiveTurn>;

export function useLiveTurn(opts: {
  onAnswer: (wav: Blob) => void;
  onError: (err: Error) => void;
  /** No speech was heard (nothing is sent). */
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

  /** Ends the turn now: sends what was said, or reports no speech. */
  function done() {
    if (ended.current) return;
    ended.current = true;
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
    if (!s.end) return;
    // Not inside the audio callback: stop() disconnects the node that is calling us.
    if (s.end === "no-speech") {
      ended.current = true;
      setTimeout(() => {
        recRef.current.cancel();
        showNoSpeech();
      }, 0);
    } else {
      setTimeout(done, 0);
    }
  }

  /** Opens the mic for a new turn (same errors as useRecorder.start). false: not started
   * (cancelled while opening, or already recording). */
  async function start(context?: AudioContext | null): Promise<boolean> {
    detector.current = new TurnDetector(cb.current.turn);
    ended.current = false;
    phaseRef.current = "waiting";
    setPhase("waiting");
    setHolds(0);
    setNoSpeech(false);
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
    setHolds(detector.current.hold().holds);
  }

  function cancel() {
    ended.current = true;
    rec.cancel();
  }

  /** Stops and returns the recording without calling onAnswer (e.g. "End the test"). Throws
   * like useRecorder.stop (a silent recording). */
  function stop(): Blob | null {
    ended.current = true;
    return recRef.current.stop();
  }

  return { state: rec.state, starting: rec.starting, secs: rec.secs, level: rec.level, phase, holds, noSpeech, start, done, hold, cancel, stop, clearNoSpeech: () => setNoSpeech(false) };
}
