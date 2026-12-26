"use client";

// What the two examiner flows (components/mock-test, components/live-practice) share while they
// run: the request tokens, the voice, the audio context and the live status line.
//
// One voice at a time: stopVoice() stops all three ways the examiner can speak (a chunk-by-chunk
// player, the /api/tts clip slot in lib/listening-api.ts, the browser voice in
// lib/text-to-speech.ts). It runs before the mic opens (the mic must not hear the examiner) and
// on every jump in the flow.
//
// Tokens: every user action takes a new token (++tokenRef.current); a speech, timer or request
// that ends later only goes on with the flow when the token is still the same. runRef: one per
// run (test), so an upload of an earlier run that ends late does not write into this one.

import { useEffect, useRef, useState } from "react";
import { stopTts } from "@/lib/listening-api";
import { interruptSpeech } from "@/lib/chunk-player";
import { stopSpeaking } from "@/lib/text-to-speech";
import { AudioStartError, unlockAudioContext } from "@/lib/wav-recorder";
import { useI18n } from "@/lib/i18n";
import { statusLine } from "./flow";

/** Stops every examiner voice (one voice at a time). */
export function stopVoice() {
  interruptSpeech();
  stopTts();
  stopSpeaking();
}

/**
 * Call it after the recorder hooks: on unmount `onUnmount` runs first (the caller's own timers),
 * then (with invalidateOnUnmount) the token moves on so no speech or request that ends later goes
 * on, then the voice stops and the audio context closes.
 */
export function useExaminerTurn(opts: { onUnmount?: () => void; invalidateOnUnmount?: boolean } = {}) {
  const { t } = useI18n();
  // Live mode: what the live region says ("Your turn", "Got it").
  const [status, setStatus] = useState("");
  const tokenRef = useRef(0);
  const runRef = useRef(0);
  // "Got it" is said together with the next line (a new status right away would replace it
  // before a screen reader reads it).
  const gotIt = useRef(false);
  // Made and resumed in the start click and used for every recording: browsers that only start
  // audio in a click (Safari) then also let the automatic starts record.
  const audioCtx = useRef<AudioContext | null>(null);
  const unmountOpts = useRef(opts);
  useEffect(() => {
    unmountOpts.current = opts;
  });

  useEffect(
    () => () => {
      unmountOpts.current.onUnmount?.();
      if (unmountOpts.current.invalidateOnUnmount) tokenRef.current++;
      stopVoice();
      void audioCtx.current?.close().catch(() => undefined);
    },
    [],
  );

  /** Sets the live status line, after a pending "Got it". */
  function say(text: string) {
    const pre = gotIt.current;
    gotIt.current = false;
    setStatus(statusLine(pre, t("live.gotIt"), text));
  }

  /** An answer came in: "Got it" now, and again in front of the next line. */
  function sayGotIt() {
    gotIt.current = true;
    setStatus(t("live.gotIt"));
  }

  function closeAudio() {
    void audioCtx.current?.close().catch(() => undefined);
    audioCtx.current = null;
  }

  /** A new audio context, made inside a click so it is allowed to run. */
  function newAudioContext() {
    closeAudio();
    audioCtx.current = unlockAudioContext();
  }

  /** A tap (the fallback when the mic could not open by itself): this click may start audio. */
  function unlockOnTap(auto: boolean) {
    if (!auto && audioCtx.current?.state !== "running") newAudioContext();
  }

  /** The context recordings use (null before the first start). */
  const audioContext = () => audioCtx.current;

  /** The message when the live mic could not start: blocked audio, else no mic access. */
  function liveMicError(err: unknown): string {
    return err instanceof AudioStartError ? t("live.blocked") : t("common.micDenied");
  }

  return { status, setStatus, tokenRef, runRef, say, sayGotIt, closeAudio, newAudioContext, unlockOnTap, audioContext, liveMicError };
}

export type ExaminerTurn = ReturnType<typeof useExaminerTurn>;
