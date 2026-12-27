"use client";

import { useEffect, useRef, useState } from "react";
import { PitchChart, PitchLegendLine } from "@/components/charts/pitch-chart";
import { Icon, type IconName } from "@/components/icon";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { primeAudio, stopTts, takeTtsTurn, ttsSrc } from "@/lib/listening-api";
import { MIN_VOICED, isFlatter, toContour, trackPitch, type Contour } from "@/lib/pitch";
import { speakNaturalDone } from "@/lib/text-to-speech";
import { ttsVoiceParam } from "@/lib/sample-voice";
import { useSessionStore } from "@/lib/session-store";
import { splitForTts } from "@/lib/voice-pick";

// "Compare with the sample" on the Practice result (ELSA / Speechling style): play the natural
// sample and then the learner's own recording right after (or each alone), and an intonation
// chart of both. Pitch is measured in the browser (lib/pitch.ts, ~20 ms for 5 s of audio, so it
// runs on the main thread). If the audio can't be decoded the chart is hidden; the buttons stay.

type Play = "both" | "sample" | "mine";
type Analysis = { status: "loading" } | { status: "failed" } | { status: "done"; sample: Contour; mine: Contour };

// Pitch needs no more than 16 kHz; decoding straight to it also resamples the 24 kHz clip.
const DECODE_RATE = 16000;

async function decodeMono(ctx: BaseAudioContext, data: ArrayBuffer): Promise<Float32Array> {
  const buf = await ctx.decodeAudioData(data);
  if (buf.numberOfChannels === 1) return buf.getChannelData(0);
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += ch[i] / buf.numberOfChannels;
  }
  return out;
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Pitch contours of the sample clip (the same pieces speakNatural plays) and of the recording. */
async function analyse(text: string, recording: Blob, voice: string): Promise<{ sample: Contour; mine: Contour }> {
  const ctx = new OfflineAudioContext(1, 1, DECODE_RATE);
  // The learner's sample voice: the chart shows the voice they hear (and reuses that cached clip).
  const urls = await Promise.all(splitForTts(text).map((p) => ttsSrc(p, { voice })));
  if (!urls.length) throw new Error("no sample");
  const parts = await Promise.all(urls.map(async (u) => decodeMono(ctx, await (await fetch(u)).arrayBuffer())));
  const mineAudio = await decodeMono(ctx, await recording.arrayBuffer());
  const start = performance.now();
  const sample = toContour(trackPitch(concat(parts), ctx.sampleRate));
  const mine = toContour(trackPitch(mineAudio, ctx.sampleRate));
  // Visible in the browser's performance panel / performance.getEntriesByName("speakup:pitch").
  performance.measure?.("speakup:pitch", { start, end: performance.now() });
  return { sample, mine };
}

/** Plays the learner's recording in el as the app's one clip (stops the sample voice and is
 * stopped by any other clip). Resolves true at the end, false when stopped. */
function playOwn(el: HTMLAudioElement, src: string): Promise<boolean> {
  const turn = takeTtsTurn();
  return new Promise((resolve) => {
    let done = false;
    const settle = (v: boolean) => {
      if (done) return;
      done = true;
      el.onended = null;
      el.onerror = null;
      el.onpause = null;
      resolve(v);
    };
    turn.attach({
      pause() {
        settle(false);
        el.pause();
      },
    });
    el.onended = () => settle(true);
    // A pause from outside the app (media key, phone call, browser media controls) ends this
    // play as "stopped", as in playTts. At a natural end "pause" comes with el.ended already true.
    el.onpause = () => {
      if (!el.ended) settle(false);
    };
    el.onerror = () => settle(false);
    el.muted = false;
    el.src = src;
    el.play().catch(() => settle(false));
  });
}

const fmt = (v: number) => (Math.round(v * 10) / 10).toString();

// active=false (the "More feedback" block it sits in was closed) stops what it plays.
export function ShadowCompare({ text, recordingBlob, recordingUrl, active = true }: { text: string; recordingBlob: Blob; recordingUrl: string; active?: boolean }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<Play | null>(null);
  const [phase, setPhase] = useState<"sample" | "mine" | null>(null);
  const [analysis, setAnalysis] = useState<Analysis>({ status: "loading" });
  const run = useRef(0);
  const ownEl = useRef<HTMLAudioElement | null>(null);
  const primed = useRef(false);

  const voice = useSessionStore((s) => ttsVoiceParam(s.user?.sampleVoice));
  useEffect(() => {
    let cancelled = false;
    analyse(text, recordingBlob, voice).then(
      (r) => {
        if (!cancelled) setAnalysis({ status: "done", ...r });
      },
      () => {
        if (!cancelled) setAnalysis({ status: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [text, recordingBlob, voice]);

  // Leaving the result (retry, next sentence) stops what this block plays.
  const playingRef = useRef(false);
  useEffect(
    () => () => {
      run.current++;
      if (playingRef.current) stopTts();
      ownEl.current?.pause();
    },
    [],
  );

  // Closed while playing: stop the sound the way an outside pause (media key) does, so the
  // running start() settles and resets the buttons itself.
  useEffect(() => {
    if (active || !playingRef.current) return;
    stopTts();
    ownEl.current?.pause();
  }, [active]);

  function ownAudio(): HTMLAudioElement {
    ownEl.current ??= new Audio();
    return ownEl.current;
  }

  async function start(which: Play) {
    const id = ++run.current;
    const el = ownAudio();
    // iOS only lets an element play after a tap started it once; the recording plays after the
    // sample (outside the tap), so start this element in the tap with the same silent, unmuted
    // clip unlockAudio() uses for the sample's element (a muted play needs no tap, so iOS may not
    // count it). The silent clip is also never heard, unlike a muted start of the recording.
    if (which === "both" && !primed.current) {
      primed.current = true;
      primeAudio(el, () => {
        primed.current = false;
      });
    }
    setMode(which);
    playingRef.current = true;
    try {
      if (which !== "mine") {
        setPhase("sample");
        const finished = await speakNaturalDone(text);
        if (!finished || id !== run.current || which === "sample") return;
      }
      setPhase("mine");
      await playOwn(el, recordingUrl);
    } finally {
      if (id === run.current) {
        playingRef.current = false;
        setMode(null);
        setPhase(null);
      }
    }
  }

  function stop() {
    run.current++;
    playingRef.current = false;
    stopTts();
    ownEl.current?.pause();
    setMode(null);
    setPhase(null);
  }

  const buttons: { id: Play; icon: IconName; label: MessageKey; cls: string }[] = [
    { id: "both", icon: "compare", label: "practice.compare.both", cls: "ds-btn ds-btn-sm" },
    { id: "sample", icon: "listen", label: "practice.compare.sample", cls: "ds-btn ds-btn-outline ds-btn-sm" },
    { id: "mine", icon: "play", label: "practice.compare.mine", cls: "ds-btn ds-btn-outline ds-btn-sm" },
  ];

  const tooLittle = analysis.status === "done" && (analysis.sample.voiced < MIN_VOICED || analysis.mine.voiced < MIN_VOICED);
  const flatter = analysis.status === "done" && isFlatter(analysis.sample, analysis.mine);

  return (
    <section className="ds-card" aria-labelledby="shadow-compare-title" style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <div>
        <h2 id="shadow-compare-title" style={{ margin: 0, font: "700 var(--text-lg)/1.3 var(--font-display)" }}>
          {t("practice.compare.title")}
        </h2>
        <p style={{ margin: "4px 0 0", fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("practice.compare.intro")}</p>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        {buttons.map((b) =>
          mode === b.id ? (
            <button key={b.id} onClick={stop} className={b.cls}>
              <Icon name="stop" />
              <span>{t("practice.compare.stop")}</span>
            </button>
          ) : (
            <button key={b.id} onClick={() => void start(b.id)} className={b.cls}>
              <Icon name={b.icon} />
              <span>{t(b.label)}</span>
            </button>
          ),
        )}
        <span aria-live="polite" style={{ fontSize: "var(--text-sm)", color: "var(--ds-primary)", fontWeight: 600 }}>
          {phase === "sample" ? t("practice.compare.nowSample") : phase === "mine" ? t("practice.compare.nowMine") : ""}
        </span>
      </div>

      <div style={{ borderTop: "1px solid var(--ds-border-subtle)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text-secondary)" }}>{t("practice.compare.chartTitle")}</div>
        {analysis.status === "loading" && (
          <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
            <Icon name="loading" spin style={{ marginRight: 8 }} />
            {t("practice.compare.loading")}
          </div>
        )}
        {analysis.status === "failed" && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("practice.compare.unavailable")}</div>}
        {tooLittle && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("practice.compare.tooLittleVoice")}</div>}
        {analysis.status === "done" && !tooLittle && (
          <>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }} aria-hidden="true">
              {t("practice.compare.higher")}
            </div>
            <PitchChart
              sample={analysis.sample}
              mine={analysis.mine}
              label={`${t("practice.compare.summary", { sample: fmt(analysis.sample.rangeSt), mine: fmt(analysis.mine.rangeSt) })}${flatter ? ` ${t("practice.compare.flatter")}` : ""}`}
            />
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "6px 16px", fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
              <span aria-hidden="true">{t("practice.compare.lower")}</span>
              <span style={{ display: "flex", gap: 16 }} aria-hidden="true">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <PitchLegendLine dashed color="var(--ds-info)" />
                  {t("practice.compare.legendSample")}
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <PitchLegendLine color="var(--ds-primary)" />
                  {t("practice.compare.legendMine")}
                </span>
              </span>
            </div>
            {flatter && (
              <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text)", fontWeight: 600 }} aria-hidden="true">
                {t("practice.compare.flatter")}
              </p>
            )}
            <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("practice.compare.chartHelp")}</p>
          </>
        )}
      </div>
    </section>
  );
}
