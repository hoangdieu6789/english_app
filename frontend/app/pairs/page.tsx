"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { Icon } from "@/components/icon";
import { SoundHelpButton } from "@/components/sound-help-button";
import { useI18n } from "@/lib/i18n";
import { stopTts, takeTtsTurn, ttsSrc } from "@/lib/listening-api";
import { CONTRASTS, listenRounds, listenScore, orderByWeakness, sayItems, targetSoundScore, type Contrast, type ListenRound, type Sound } from "@/lib/minimal-pairs";
import { progressQuery } from "@/lib/progress-api";
import { scoreWord, type PhonemeScore } from "@/lib/pronunciation-api";
import { scoreColor } from "@/lib/score-color";
import { speakEnglish } from "@/lib/text-to-speech";
import { useRecorder } from "@/lib/use-recorder";
import { useTabs } from "@/lib/use-tabs";

const WIDTH = 940;
const ROUNDS = 10;
const PAIR_MODES = ["listen", "say"] as const;
const MAX_WORD_SECONDS = 5;
const GOOD = 85; // same bands as lib/score-color.ts
const OK = 70;

// One clip at a time (shared with the rest of the app: lib/clip-slot.ts). Every new clip (or a
// stop) takes a new turn, so a slow earlier request that finishes later is dropped instead of
// cutting in over the newer clip.

/** Stops the clip and the browser voice, and drops any clip still loading. */
function stopAudio() {
  stopTts();
}

/** The natural (Azure) voice; the browser voice when the backend cannot make the clip. */
function say(word: string, slow = false) {
  const turn = takeTtsTurn();
  const fallback = () => {
    if (turn.current()) speakEnglish(word, slow ? 0.55 : 0.9);
  };
  ttsSrc(word, { slow })
    .then((src) => {
      if (!turn.current()) return;
      const a = new Audio(src);
      turn.attach(a);
      a.onerror = fallback;
      return a.play();
    })
    .catch(fallback);
}

const sound = (ipa: string) => `/${ipa}/`;

function ListenButtons({ word }: { word: string }) {
  const { t } = useI18n();
  return (
    <span style={{ display: "inline-flex", gap: 6 }}>
      <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => say(word)} aria-label={`${t("common.listenSample")}: ${word}`}>
        <Icon name="listen" />
        <span>{word}</span>
      </button>
      <button type="button" className="ds-btn ds-btn-text ds-btn-sm" onClick={() => say(word, true)} aria-label={`${t("common.listenSlow")}: ${word}`} title={t("common.listenSlow")}>
        <Icon name="listenSlow" />
      </button>
    </span>
  );
}

function ListenDrill({ contrast }: { contrast: Contrast }) {
  const { t } = useI18n();
  const [rounds, setRounds] = useState<ListenRound[] | null>(null);
  const [i, setI] = useState(0);
  const [choice, setChoice] = useState<0 | 1 | null>(null);
  // Missed rounds by round index: a round can only be missed once.
  const [missed, setMissed] = useState<Record<number, ListenRound>>({});
  const [finished, setFinished] = useState(false);
  // The round already answered: a double tap (before React re-renders) is ignored.
  const answered = useRef(-1);
  useEffect(() => stopAudio, []); // a new sound pair, mode or page stops the clip

  // Rounds are made on a click (random words, and the audio starts from a user gesture).
  function start() {
    const r = listenRounds(contrast, ROUNDS);
    answered.current = -1;
    setRounds(r);
    setI(0);
    setChoice(null);
    setMissed({});
    setFinished(false);
    say(r[0].pair[r[0].answer]);
  }

  if (!rounds) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
        <p style={{ margin: 0, color: "var(--ds-text-secondary)" }}>{t("pairs.listen.intro", { n: ROUNDS })}</p>
        <button type="button" className="ds-btn" onClick={start}>
          <Icon name="play" />
          <span>{t("pairs.mode.listen")}</span>
        </button>
      </div>
    );
  }

  if (finished) {
    const missedList = Object.values(missed);
    const score = listenScore(rounds.length, Object.keys(missed).map(Number));
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ font: "700 var(--text-2xl)/1.2 var(--font-display)", color: scoreColor((score / rounds.length) * 100) }}>{t("pairs.listen.result", { score, n: rounds.length })}</div>
        <p style={{ margin: 0, color: "var(--ds-text-secondary)" }}>{score >= rounds.length * 0.8 ? t("pairs.listen.resultGood") : t("pairs.listen.resultTry")}</p>
        {missedList.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("pairs.listen.missed")}</div>
            {missedList.map((r, k) => (
              <div key={k} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <ListenButtons word={r.pair[0]} />
                <ListenButtons word={r.pair[1]} />
              </div>
            ))}
          </div>
        )}
        <div>
          <button type="button" className="ds-btn" onClick={start}>
            <Icon name="refresh" />
            <span>{t("pairs.again")}</span>
          </button>
        </div>
      </div>
    );
  }

  const round = rounds[i];
  const target = round.pair[round.answer];
  const last = i === rounds.length - 1;

  function pick(k: 0 | 1) {
    if (answered.current === i) return;
    answered.current = i;
    const r = round;
    const at = i;
    setChoice(k);
    if (k !== r.answer) setMissed((m) => ({ ...m, [at]: r }));
  }

  function next() {
    if (last) {
      setFinished(true);
      return;
    }
    const r = rounds![i + 1];
    setI(i + 1);
    setChoice(null);
    say(r.pair[r.answer]);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("pairs.listen.round", { i: i + 1, n: rounds.length })}</span>
        <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => say(target)}>
          <Icon name="listen" />
          <span>{t("pairs.listen.play")}</span>
        </button>
      </div>
      <div style={{ fontWeight: 600 }}>{t("pairs.listen.question")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {([0, 1] as const).map((k) => {
          const answered = choice !== null;
          const right = answered && k === round.answer;
          const wrong = answered && k === choice && k !== round.answer;
          return (
            <button
              key={k}
              type="button"
              className="ds-btn ds-btn-outline ds-btn-lg"
              onClick={() => pick(k)}
              aria-pressed={choice === k}
              style={{
                justifyContent: "center",
                font: "700 var(--text-xl)/1.2 var(--font-display)",
                borderColor: right ? "var(--ds-success)" : wrong ? "var(--ds-danger)" : undefined,
                color: right ? "var(--ds-success)" : wrong ? "var(--ds-danger)" : undefined,
                background: right ? "var(--ds-success-bg)" : wrong ? "var(--ds-danger-bg)" : undefined,
              }}
            >
              {right && <Icon name="check" />}
              {wrong && <Icon name="close" />}
              <span>{round.pair[k]}</span>
            </button>
          );
        })}
      </div>
      {choice !== null && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }} aria-live="polite">
          <div style={{ fontWeight: 700, color: choice === round.answer ? "var(--ds-success)" : "var(--ds-danger)" }}>
            {choice === round.answer ? t("pairs.listen.right") : t("pairs.listen.wrong", { word: target })}
          </div>
          <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("pairs.listen.compare")}</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <ListenButtons word={round.pair[0]} />
            <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
              {sound(contrast.a.ipa)} · {sound(contrast.b.ipa)}
            </span>
            <ListenButtons word={round.pair[1]} />
          </div>
          <div>
            <button type="button" className="ds-btn" onClick={next}>
              <span>{last ? t("pairs.listen.finish") : t("pairs.listen.next")}</span>
              <Icon name="next" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

type SayResult = { score: number; heard: string; phonemes: PhonemeScore[] };

function SayDrill({ contrast }: { contrast: Contrast }) {
  const { t } = useI18n();
  const [items, setItems] = useState(() => sayItems(contrast));
  const [i, setI] = useState(0);
  const [state, setState] = useState<"idle" | "starting" | "recording" | "scoring">("idle");
  // Set at once (state updates later): a second tap while the mic opens must not start a second recorder.
  const startingRef = useRef(false);
  const [result, setResult] = useState<SayResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => stopAudio, []);
  const recorder = useRecorder(
    MAX_WORD_SECONDS,
    (wav) => score(wav),
    (err) => {
      setError(err.message);
      setState("idle");
    },
  );

  const done = i >= items.length;
  const item = items[Math.min(i, items.length - 1)];
  const side = item.side === 0 ? contrast.a : contrast.b;
  const pair = contrast.pairs.find((p) => p[item.side] === item.word);
  const other = pair ? pair[item.side === 0 ? 1 : 0] : "";

  async function score(wav: Blob) {
    setState("scoring");
    try {
      const r = await scoreWord(item.word, wav);
      setResult({ score: r.score, heard: r.heard, phonemes: r.phonemes ?? [] });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("tips.scoringFailed"));
    } finally {
      setState("idle");
    }
  }

  async function toggleRecording() {
    if (startingRef.current || state === "starting" || state === "scoring") return;
    setError(null);
    if (state === "recording") {
      try {
        const wav = recorder.stop();
        if (wav) score(wav);
        else setState("idle");
      } catch (err) {
        setError(err instanceof Error ? err.message : t("common.noAudio"));
        setState("idle");
      }
      return;
    }
    startingRef.current = true;
    setState("starting");
    try {
      stopAudio(); // the model clip must not play into the microphone
      await recorder.start();
      setState("recording");
    } catch {
      setError(t("tips.micDenied"));
      setState("idle");
    } finally {
      startingRef.current = false;
    }
  }

  function next() {
    setI(i + 1);
    setResult(null);
    setError(null);
  }

  function again() {
    setItems(sayItems(contrast));
    setI(0);
    setResult(null);
    setError(null);
  }

  if (done) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
        <p style={{ margin: 0 }}>{t("pairs.say.done")}</p>
        <button type="button" className="ds-btn" onClick={again}>
          <Icon name="refresh" />
          <span>{t("pairs.again")}</span>
        </button>
      </div>
    );
  }

  const target = result ? targetSoundScore(result.phonemes, side.phoneme, contrast.occurrence) : null;
  const shown = target ?? result?.score ?? 0;
  const busy = state === "scoring" || state === "starting";
  // No model clip while the mic is open (or opening): it would be recorded with the learner.
  const micOn = state === "recording" || state === "starting";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
        <span>{t("pairs.say.word", { i: i + 1, n: items.length })}</span>
        <span>{t("pairs.say.intro", { sound: sound(side.ipa) })}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "16px 8px", borderRadius: "var(--ds-radius-lg)", background: "var(--ds-surface-subtle)" }}>
        <div style={{ font: "800 var(--text-3xl)/1.2 var(--font-display)", overflowWrap: "anywhere", textAlign: "center" }}>{item.word}</div>
        <div style={{ fontWeight: 700, color: "var(--ds-primary)" }}>{sound(side.ipa)}</div>
        {other && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("pairs.say.notThis", { word: other })}</div>}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "center" }}>
        <button type="button" className="ds-btn ds-btn-outline" onClick={() => say(item.word)} disabled={micOn}>
          <Icon name="listen" />
          <span>{t("common.listenSample")}</span>
        </button>
        <button type="button" className="ds-btn ds-btn-outline" onClick={() => say(item.word, true)} disabled={micOn}>
          <Icon name="listenSlow" />
          <span>{t("common.listenSlow")}</span>
        </button>
        <button type="button" className="ds-btn" onClick={toggleRecording} disabled={busy} aria-busy={busy || undefined}>
          <Icon name={state === "recording" ? "stop" : busy ? "loading" : "record"} spin={busy} />
          <span>
            {state === "recording"
              ? t("tips.stop", { secs: MAX_WORD_SECONDS - recorder.secs })
              : state === "starting"
                ? t("pairs.say.starting")
                : busy
                  ? t("tips.scoring")
                  : result
                    ? t("tips.retry")
                    : t("pairs.say.record")}
          </span>
        </button>
      </div>
      {error && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>{error}</div>}
      {result && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }} aria-live="polite">
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "baseline" }}>
            {target !== null && <b style={{ fontSize: "var(--text-lg)", color: scoreColor(target) }}>{t("pairs.say.targetScore", { sound: sound(side.ipa), score: Math.round(target) })}</b>}
            <span style={{ color: target === null ? scoreColor(result.score) : "var(--ds-text-secondary)", fontWeight: target === null ? 700 : 400 }}>
              {t("pairs.say.wordScore", { score: Math.round(result.score) })}
            </span>
          </div>
          {target === null && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("pairs.say.noPhoneme")}</div>}
          <div style={{ color: scoreColor(shown) }}>{shown >= GOOD ? t("pairs.say.good") : shown >= OK ? t("pairs.say.ok") : t("pairs.say.bad")}</div>
          {result.heard && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("pairs.say.heard", { heard: result.heard })}</div>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <ListenButtons word={item.word} />
            {other && <ListenButtons word={other} />}
          </div>
        </div>
      )}
      <div>
        <button type="button" className={result ? "ds-btn" : "ds-btn ds-btn-text"} onClick={next} disabled={state !== "idle"}>
          <span>{t("pairs.say.next")}</span>
          <Icon name="next" />
        </button>
      </div>
    </div>
  );
}

function ContrastButton({ contrast, weakest, weakSound, selected, onSelect }: { contrast: Contrast; weakest: number | null; weakSound: Sound | null; selected: boolean; onSelect: () => void }) {
  const { t, lang } = useI18n();
  const example = contrast.pairs[0].join(" / ");
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className="ds-card"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: "var(--ds-card-pad-sm)",
        textAlign: "left",
        cursor: "pointer",
        font: "inherit",
        color: "inherit",
        borderColor: selected ? "var(--ds-primary)" : undefined,
        background: selected ? "var(--ds-primary-50)" : undefined,
      }}
    >
      <span style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, width: "100%" }}>
        <span style={{ font: "700 var(--text-lg)/1.2 var(--font-display)" }}>
          {sound(contrast.a.ipa)} – {sound(contrast.b.ipa)}
        </span>
        {selected && <span style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--ds-primary)" }}>{t("pairs.selected")}</span>}
      </span>
      <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.5 }}>{contrast.tip[lang]}</span>
      <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("pairs.examples", { n: contrast.pairs.length, example })}</span>
      {weakest !== null && weakSound && (
        <span style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: scoreColor(weakest) }}>{t("pairs.yourScore", { sound: sound(weakSound.ipa), score: Math.round(weakest) })}</span>
      )}
    </button>
  );
}

export default function PairsPage() {
  const { t, lang } = useI18n();
  const progress = useQuery(progressQuery);
  const ordered = orderByWeakness(CONTRASTS, progress.data?.hardPhonemes);
  const hasData = ordered.some((x) => x.weakest !== null);
  const [picked, setPicked] = useState<string | null>(null);
  const [mode, setMode] = useState<"listen" | "say">("listen");
  const drillRef = useRef<HTMLElement>(null);
  const contrast = ordered.find((x) => x.contrast.id === picked)?.contrast ?? ordered[0].contrast;

  // A link like /pairs?c=th-s (from the mouth-shape guide) opens that pair.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get("c");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the pair is read once from the URL
    if (c && CONTRASTS.some((x) => x.id === c)) setPicked(c);
  }, []);

  function select(id: string) {
    setPicked(id);
    drillRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // Manual activation: a new mode starts the drill over (its rounds are lost), so the arrows only
  // move the focus; Enter / Space switches.
  const modeTabs = useTabs({ tabs: PAIR_MODES, selected: mode, onSelect: setMode, label: t("pairs.modes"), activation: "manual" });

  const tabStyle = (on: boolean): React.CSSProperties => ({
    border: "none",
    cursor: "pointer",
    fontFamily: "inherit",
    fontWeight: 600,
    fontSize: "var(--text-sm)",
    padding: "8px 18px",
    minHeight: 44,
    borderRadius: 99,
    whiteSpace: "nowrap",
    background: on ? "var(--ds-surface)" : "transparent",
    color: on ? "var(--ds-primary)" : "var(--ds-text-muted)",
    boxShadow: on ? "var(--ds-shadow-xs)" : "none",
  });

  return (
    <AppShell width={WIDTH}>
      <div className="fade" style={{ maxWidth: WIDTH, margin: "0 auto", display: "flex", flexDirection: "column", gap: 20 }}>
        <section ref={drillRef} className="ds-card" style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 14, scrollMarginTop: 80 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <h2 style={{ margin: 0, font: "700 var(--text-xl)/1.2 var(--font-display)" }}>
              {sound(contrast.a.ipa)} – {sound(contrast.b.ipa)}
            </h2>
            <p style={{ margin: 0, display: "flex", gap: 8, alignItems: "flex-start", fontSize: "var(--text-sm)", lineHeight: 1.6, color: "var(--ds-text-secondary)" }}>
              {/* The icon sits on the first line of the tip (16px icon, 1.6 line height). */}
              <span style={{ display: "inline-flex", flex: "none", marginTop: "0.3em", color: "var(--ds-warning)" }}>
                <Icon name="tip" />
              </span>
              <span>{contrast.tip[lang]}</span>
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
              <SoundHelpButton key={`a-${contrast.id}`} phoneme={contrast.a.phoneme} withSound />
              <SoundHelpButton key={`b-${contrast.id}`} phoneme={contrast.b.phoneme} withSound />
            </div>
          </div>
          <div style={{ display: "flex", minWidth: 0 }}>
            <div {...modeTabs.listProps} className="ds-tabs" style={{ display: "inline-flex", background: "var(--ds-surface-muted)", borderRadius: "var(--ds-radius-full)", padding: 3 }}>
              {PAIR_MODES.map((m) => (
                <button key={m} {...modeTabs.tabProps(m)} onClick={() => setMode(m)} style={tabStyle(mode === m)}>
                  {t(`pairs.mode.${m}`)}
                </button>
              ))}
            </div>
          </div>
          {/* key: a new contrast or mode starts a fresh drill */}
          <div {...modeTabs.panelProps} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {mode === "listen" ? <ListenDrill key={`l-${contrast.id}`} contrast={contrast} /> : <SayDrill key={`s-${contrast.id}`} contrast={contrast} />}
          </div>
        </section>

        <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, font: "700 var(--text-lg)/1.3 var(--font-display)" }}>{t("pairs.listTitle")}</h2>
            <p style={{ margin: "4px 0 0", fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{hasData ? t("pairs.listWeak") : t("pairs.listDefault")}</p>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12 }}>
            {ordered.map(({ contrast: c, weakest, weakSound }) => (
              <ContrastButton key={c.id} contrast={c} weakest={weakest} weakSound={weakSound} selected={c.id === contrast.id} onSelect={() => select(c.id)} />
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
