"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { claimSpeech, playChunks, releaseSpeech, type ChunkStep } from "@/lib/chunk-player";
import { repeatGapMs, thoughtGroups } from "@/lib/chunking";
import { useI18n } from "@/lib/i18n";
import { stopTts } from "@/lib/listening-api";
import { prefetchNatural, sampleTtsVoice, speakNatural, stopSpeaking } from "@/lib/text-to-speech";
import { splitForTts } from "@/lib/voice-pick";
import { Icon } from "@/components/icon";

// Show the / marks between thought groups: one setting per device, on by default.
const PREF_KEY = "speakup.chunks";
const PREF_EVENT = "speakup-chunks";

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(PREF_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(PREF_EVENT, cb);
  };
}

function readPref(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== "off";
  } catch {
    return true; // storage blocked (private mode, sandbox)
  }
}

export function useShowChunks(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, readPref, () => true);
  const set = (v: boolean) => {
    try {
      localStorage.setItem(PREF_KEY, v ? "on" : "off");
    } catch {
      // not saved; the change is lost on reload
    }
    window.dispatchEvent(new Event(PREF_EVENT));
  };
  return [on, set];
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * English text split into thought groups ("I go to work / by bus"), with "listen and repeat,
 * chunk by chunk" practice. `groups` overrides the automatic split (hand-made examples).
 */
export function ChunkedText({
  text,
  groups: given,
  size = "body",
  controls = true,
  guideLink = false,
  extra,
  children,
}: {
  text: string;
  groups?: string[];
  size?: "display" | "body";
  controls?: boolean;
  guideLink?: boolean;
  extra?: React.ReactNode; // more buttons, first in the button row
  children?: React.ReactNode; // shown between the text and the buttons (phonetics, gloss)
}) {
  const { t } = useI18n();
  const [show, setShow] = useShowChunks();
  const groups = useMemo(() => given ?? thoughtGroups(text), [given, text]);
  const [step, setStep] = useState<ChunkStep | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  // Leaving the page (or new text / new groups) stops the practice and the voice.
  const groupsKey = groups.join("|");
  useEffect(
    () => () => {
      if (stopRef.current) {
        stopRef.current();
        stopSpeaking();
        stopTts();
      }
    },
    [groupsKey],
  );

  function start() {
    stopRef.current?.();
    // Stop any other voice first (an Azure clip from "Listen"), THEN own the page's one speech
    // queue: another player or a "Listen" button stops this one (and starting this one stops them).
    stopTts();
    stopSpeaking();
    const mine = () => stopRef.current?.();
    claimSpeech(mine);
    // Load clips a little ahead, not all at once (a long IELTS answer has 20-50 chunks; Azure's
    // free tier takes 20 requests a minute): the first three by the time chunk 1 plays, then the
    // chunk two ahead each time one starts; the whole text when the last chunk starts.
    // One voice for the whole play (the learner's sample voice), so each clip loaded ahead is the
    // one that is played. A voice changed in Settings during a play is used from the next play.
    const whole = splitForTts(groups.join(" "));
    const voice = sampleTtsVoice();
    prefetchNatural(groups.slice(0, 2), { voice });
    let n = 0; // index of each speak call (indexOf would find the first of two equal groups)
    stopRef.current = playChunks(groups, {
      speak: (g) => {
        const i = n++;
        if (i < groups.length) prefetchNatural(i + 2 < groups.length ? [groups[i + 2]] : i === groups.length - 1 ? whole : [], { voice });
        return speakNatural(g, { own: true, voice });
      },
      wait,
      gapMs: repeatGapMs,
      onStep: (s) => {
        setStep(s);
        if (!s) {
          stopRef.current = null;
          releaseSpeech(mine);
        }
      },
    });
  }

  function stop() {
    stopRef.current?.();
    stopSpeaking();
    stopTts();
  }

  const playing = step !== null;
  const marks = show || playing;
  const font = size === "display" ? "600 var(--text-3xl)/1.5 var(--font-display)" : "450 var(--text-base)/1.8 var(--font-sans)";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: size === "display" ? "center" : "flex-start" }}>
      <div style={{ font, color: "var(--ds-text)" }}>
        {marks
          ? groups.map((g, i) => {
              const active = step !== null && (step.index === i || step.index === -1);
              return (
                <span key={i}>
                  {i > 0 && (
                    <span aria-hidden style={{ color: "var(--ds-text-muted)", fontWeight: 400, padding: "0 0.3em" }}>
                      /
                    </span>
                  )}
                  <span
                    style={{
                      borderRadius: 6,
                      padding: "1px 3px",
                      background: active ? "var(--ds-primary-50)" : "transparent",
                      boxShadow: active ? "inset 0 -2px 0 var(--ds-primary)" : "none",
                      transition: "background .2s",
                    }}
                  >
                    {g}
                  </span>
                </span>
              );
            })
          : text}
      </div>

      {children}

      {controls && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: size === "display" ? "center" : "flex-start" }}>
          {extra}
          {playing ? (
            <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={stop}>
              <Icon name="stop" />
              <span>{t("chunk.stop")}</span>
            </button>
          ) : (
            <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={start} disabled={groups.length === 0}>
              <Icon name="play" />
              <span>{t("chunk.listenByChunk")}</span>
            </button>
          )}
          <button
            type="button"
            className="ds-btn ds-btn-text ds-btn-sm"
            aria-pressed={show}
            title={t("chunk.toggleHint")}
            onClick={() => setShow(!show)}
          >
            <Icon name={show ? "show" : "hide"} />
            <span>{t("chunk.toggle")}</span>
          </button>
          {guideLink && (
            <Link href="/chunking" className="ds-btn ds-btn-text ds-btn-sm">
              <Icon name="tip" />
              <span>{t("chunk.howTo")}</span>
            </Link>
          )}
        </div>
      )}

      <div aria-live="polite" style={{ fontSize: "var(--text-sm)", color: "var(--ds-primary)", fontWeight: 600 }}>
        {step?.phase === "listen" && t("chunk.stepListen", { n: step.index + 1, total: groups.length })}
        {step?.phase === "repeat" && t("chunk.stepRepeat")}
        {step?.phase === "whole" && t("chunk.stepWhole")}
      </div>
    </div>
  );
}
