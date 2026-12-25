"use client";

import { useEffect, useRef, useState } from "react";
import { WavRecorder, type StartOptions } from "@/lib/wav-recorder";

// Azure's REST API for short audio takes at most 60 s; stop a little before that.
export const MAX_ANSWER_SECONDS = 55;

type RecorderState = "idle" | "recording";

/**
 * Microphone recording with a running timer. Recording stops by itself after maxSeconds
 * and the WAV is passed to onAutoStop, so a long answer is never lost (onAutoStopError gets
 * the error when the recording cannot be used, e.g. a silent microphone).
 * `quiet` turns true when nothing louder than near-silence was heard in the first 3 s.
 */
export function useRecorder(maxSeconds: number, onAutoStop: (wav: Blob) => void, onAutoStopError?: (err: Error) => void) {
  const [state, setState] = useState<RecorderState>("idle");
  const [secs, setSecs] = useState(0);
  const [level, setLevel] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const onAutoStopErrorRef = useRef(onAutoStopError);
  const recorderRef = useRef<WavRecorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onAutoStopRef = useRef(onAutoStop);
  const unmountedRef = useRef(false);
  // starting: the mic is opening (start() has not finished); a second start is ignored then.
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    onAutoStopRef.current = onAutoStop;
    onAutoStopErrorRef.current = onAutoStopError;
  }, [onAutoStop, onAutoStopError]);

  function clearTimer() {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }

  function stop(): Blob | null {
    clearTimer();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    setState("idle");
    return recorder ? recorder.stop() : null;
  }

  async function start(opts: { context?: AudioContext | null; onBlock?: StartOptions["onBlock"] } = {}): Promise<boolean> {
    // A second start while the mic opens (a tap during an automatic start) is ignored.
    if (startingRef.current || recorderRef.current) return false;
    const abort = new AbortController();
    abortRef.current = abort;
    startingRef.current = true;
    setStarting(true);
    const recorder = new WavRecorder();
    try {
      await recorder.start({ context: opts.context, signal: abort.signal, onBlock: opts.onBlock });
    } catch (err) {
      if (abort.signal.aborted) return false; // cancelled while opening: the mic is already off
      throw err;
    } finally {
      startingRef.current = false;
      if (abortRef.current === abort) abortRef.current = null;
      if (!unmountedRef.current) setStarting(false);
    }
    if (unmountedRef.current || abort.signal.aborted) {
      // The page closed (or the start was cancelled) while the microphone was opening: release it at once.
      try {
        recorder.stop();
      } catch {
        // nothing recorded yet
      }
      return false;
    }
    recorderRef.current = recorder;
    setState("recording");
    setSecs(0);
    setLevel(0);
    setQuiet(false);
    const startedAt = Date.now();
    timerRef.current = setInterval(() => {
      const elapsed = (Date.now() - startedAt) / 1000;
      const s = Math.floor(elapsed);
      setSecs(s);
      setLevel(recorder.level);
      setQuiet(elapsed >= 3 && !recorder.heardSpeech);
      if (s >= maxSeconds) {
        try {
          const wav = stop();
          if (wav) onAutoStopRef.current(wav);
        } catch (err) {
          onAutoStopErrorRef.current?.(err instanceof Error ? err : new Error(String(err)));
        }
      }
    }, 250);
    return true;
  }

  function cancel() {
    abortRef.current?.abort(); // a start still opening the mic turns it off again
    clearTimer();
    try {
      recorderRef.current?.stop();
    } catch {
      // nothing recorded yet
    }
    recorderRef.current = null;
    setState("idle");
    setSecs(0);
  }

  // Leaving the page (or switching part) while recording must release the microphone.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      abortRef.current?.abort();
      clearTimer();
      try {
        recorderRef.current?.stop();
      } catch {
        // nothing recorded yet
      }
      recorderRef.current = null;
    };
  }, []);

  return { state, starting, secs, level, quiet, start, stop, cancel };
}

export function formatSecs(s: number) {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
