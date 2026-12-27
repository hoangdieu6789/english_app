import { apiFetch, errorFrom } from "./http";
import { queryKeys } from "./query-keys";
import { getLang, translate, type MessageKey } from "@/lib/i18n";
import { createClipSlot, type ClipTurn, type Pausable } from "./clip-slot";
import { interruptSpeech } from "./chunk-player";
import { resolveAudioUrl, type WordScore } from "./pronunciation-api";
import { createTtsPause, TTS_ERROR_PAUSE_MS, ttsPauseMs } from "./tts-pause";

// Listening lessons, dictation, text to speech and the word notebook (backend: /api/lessons,
// /api/tts, /api/notebook; docs/tickets/LISTEN-001-listening-notebook-plan.md).

export type LessonSource = "ai" | "voa" | "mine";
export type LessonKind = "podcast" | "conversation" | "story" | "news" | "other";
export const AI_KINDS: LessonKind[] = ["podcast", "conversation", "story"];
export const IMPORT_KINDS: LessonKind[] = ["news", "story", "podcast", "conversation", "other"];

export type LessonProgress = { positionSec: number; listenedAt: string | null; dictationBest: number | null; linesDone: number };

export type LessonSummary = {
  id: string;
  source: LessonSource;
  kind: LessonKind;
  title: string;
  topic: string;
  band: number;
  durationSec: number;
  status: "pending" | "ready" | "failed";
  error: string;
  credit: string;
  lines: number;
  createdAt: string;
  progress: LessonProgress | null;
  mine: boolean;
  canDelete: boolean;
};

/** A transcript line; start/end are seconds in the audio, null when unknown. */
export type Segment = { speaker: string; text: string; start: number | null; end: number | null };

export type Lesson = LessonSummary & {
  segments: Segment[];
  speakers: { name: string; voice: string }[] | null;
  phrases: string[];
  audioUrl: string; // "" when the lesson is a YouTube video
  videoId: string;
  sourceUrl: string;
  timed: boolean; // segments have times (AI lessons)
};

const t = (key: MessageKey) => translate(getLang(), key);

export const lessonsQuery = (source: LessonSource) => ({
  queryKey: queryKeys.lessonsBySource(source),
  queryFn: async (): Promise<{ lessons: LessonSummary[]; canGenerate: boolean }> => {
    const res = await apiFetch(`/lessons?source=${source}`);
    if (!res.ok) throw await errorFrom(res, t("listen.err.load"));
    return res.json();
  },
});

export async function fetchLesson(id: string): Promise<Lesson> {
  const res = await apiFetch(`/lessons/${encodeURIComponent(id)}`);
  if (!res.ok) throw await errorFrom(res, t("listen.err.loadLesson"));
  return res.json();
}

/** The playable URL of the lesson audio (files on our server get the backend origin). */
export function lessonAudioSrc(l: Lesson): string {
  if (!l.audioUrl) return "";
  return l.audioUrl.startsWith("/") ? resolveAudioUrl(l.audioUrl) : l.audioUrl;
}

export async function generateLesson(kind: LessonKind, topic: string, band: number): Promise<LessonSummary> {
  const res = await apiFetch("/lessons/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, topic, band }),
  });
  if (!res.ok) throw await errorFrom(res, t("listen.err.generate"));
  return res.json();
}

export type ImportFields = {
  source: Exclude<LessonSource, "ai">;
  kind: LessonKind;
  title: string;
  transcript: string;
  audioUrl: string;
  videoUrl: string;
  sourceUrl: string;
  file: File | null;
};

export async function importLesson(f: ImportFields): Promise<Lesson> {
  const form = new FormData();
  for (const k of ["source", "kind", "title", "transcript", "audioUrl", "videoUrl", "sourceUrl"] as const) form.append(k, f[k]);
  if (f.file) form.append("audio", f.file, f.file.name);
  const res = await apiFetch("/lessons", { method: "POST", body: form });
  if (!res.ok) throw await errorFrom(res, t("listen.err.import"));
  return res.json();
}

export async function deleteLesson(id: string): Promise<void> {
  const res = await apiFetch(`/lessons/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw await errorFrom(res, t("listen.err.delete"));
}

export async function saveLessonProgress(id: string, positionSec: number): Promise<void> {
  await apiFetch(`/lessons/${encodeURIComponent(id)}/progress`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ positionSec }),
  }).catch(() => undefined);
}

export async function saveDictation(
  id: string,
  body: { segment: number; typed: string; accuracy: number; done?: boolean; runAccuracy?: number; lines?: number },
): Promise<void> {
  const res = await apiFetch(`/lessons/${encodeURIComponent(id)}/dictation`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await errorFrom(res, t("common.saveFailed"));
}

/** Path of an Azure TTS clip (cached by the backend). */
function ttsPath(text: string, opts: { slow?: boolean; voice?: string } = {}): string {
  // The backend counts characters (code points), not UTF-16 units.
  const q = new URLSearchParams({ text: Array.from(text).slice(0, 300).join("") });
  if (opts.slow) q.set("slow", "1");
  if (opts.voice) q.set("voice", opts.voice);
  return `/tts?${q}`;
}

const ttsBlobs = new Map<string, Promise<string>>();

/** A blob URL of the clip, through apiFetch so an expired session is renewed first. */
export function ttsSrc(text: string, opts: { slow?: boolean; voice?: string } = {}): Promise<string> {
  const path = ttsPath(text, opts);
  let p = ttsBlobs.get(path);
  if (!p) {
    p = apiFetch(path).then(async (res) => {
      // Daily TTS limit: stop asking for clips at once (prefetches too); callers fall back to
      // the browser voice.
      if (res.status === 429) markTtsDown(ttsPauseMs(429));
      if (!res.ok) throw await errorFrom(res, t("listen.err.tts"));
      return URL.createObjectURL(await res.blob());
    });
    p.catch(() => ttsBlobs.delete(path));
    ttsBlobs.set(path, p);
  }
  return p;
}

// One voice at a time in the whole app (lib/clip-slot.ts): a stop also cancels the browser voice
// and stops a chunk-by-chunk player (so it stops instead of skipping to its next chunk).
const ttsClips = createClipSlot<Pausable>(() => {
  interruptSpeech();
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
});

/** Stops the clip and the browser voice now, and drops any clip still loading. Returns a new
 * turn: check turn.current() before playing a clip that loaded later, and turn.attach() it.
 * keepOwner: as in playTts (the chunk player's own next piece does not stop the player). */
export function takeTtsTurn(opts: { keepOwner?: boolean } = {}): ClipTurn<Pausable> {
  return ttsClips.take(opts);
}

/** Stops the clip and the browser voice; clips still loading will not play. */
export function stopTts(): void {
  ttsClips.stop();
}

// playTts plays every clip in ONE audio element. iOS Safari only lets an element play sound
// after a tap has started it once; a clip that starts after a network wait or a pause (the next
// chunk) is outside the tap. unlockAudio(), called inside the tap, starts this element with a
// silent clip once, so later clips may play.
let sharedEl: HTMLAudioElement | null = null;
function sharedAudio(): HTMLAudioElement {
  sharedEl ??= new Audio();
  return sharedEl;
}
const SILENT_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
let unlocked = false;

/** Call inside a tap, before anything async: starts el with a silent clip (not muted: a muted
 * play is allowed without a tap, so iOS may not count it as unlocking sound), so el may play
 * later, outside the tap. onLocked runs when the browser refused (no tap): try again next tap.
 * An AbortError just means a real clip took el first, which unlocks it as well. */
export function primeAudio(el: HTMLAudioElement, onLocked?: () => void): void {
  el.muted = false;
  el.src = SILENT_WAV;
  el.play()
    .then(() => {
      if (el.src === SILENT_WAV) el.pause();
    })
    .catch((e: unknown) => {
      if (e instanceof DOMException && e.name === "NotAllowedError") onLocked?.();
    });
}

/** Call inside a click/tap handler, before anything async: lets later clips play on iOS. */
export function unlockAudio(): void {
  if (unlocked || typeof window === "undefined" || typeof Audio === "undefined") return;
  unlocked = true;
  primeAudio(sharedAudio(), () => {
    unlocked = false;
  });
  // The browser voice (fallback) has the same rule on iOS: an empty utterance in the tap unlocks it.
  if ("speechSynthesis" in window) {
    try {
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(""));
    } catch {
      // ignore
    }
  }
}

/** Plays a clip (stops the one playing at once). Resolves true when it played to the end, false
 * when it was stopped or a newer request took over (the newest request wins). Rejects when the
 * clip could not be made or played.
 * keepOwner: a player that owns the speech queue (chunk practice) plays its own next clip without
 * stopping itself (lib/clip-slot.ts). */
export async function playTts(text: string, opts: { slow?: boolean; voice?: string; keepOwner?: boolean } = {}): Promise<boolean> {
  const turn = ttsClips.take({ keepOwner: opts.keepOwner });
  let src: string;
  try {
    src = await ttsSrc(text, opts);
  } catch (e) {
    if (!turn.current()) return false;
    throw e;
  }
  if (!turn.current()) return false;
  const el = sharedAudio();
  return new Promise<boolean>((resolve, reject) => {
    let done = false;
    const settle = (fn: () => void) => {
      if (done) return;
      done = true;
      el.onended = null;
      el.onerror = null;
      el.onpause = null;
      fn();
    };
    // A stop (new turn, stopTts) ends THIS play. Not the element's "pause" event: browsers fire
    // "pause" just before "ended" at a natural end, and a late "pause" from the previous clip
    // must not end the next one.
    turn.attach({
      pause() {
        settle(() => resolve(false));
        el.pause();
      },
    });
    el.onended = () => settle(() => resolve(true));
    // A pause from outside the app (media key, phone call, browser media controls) ends this play
    // as "stopped". At a natural end "pause" comes with el.ended already true: skip it. A late
    // "pause" of the previous clip can't land here: setting src drops its queued events.
    el.onpause = () => {
      if (!el.ended) settle(() => resolve(false));
    };
    el.onerror = () => settle(() => (turn.current() ? reject(new Error(t("listen.err.tts"))) : resolve(false)));
    el.src = src;
    el.play().catch((e) => settle(() => (turn.current() ? reject(e) : resolve(false))));
  });
}

/** Loads clips in the background (the backend caches them), so playing them later has no wait. */
export function prefetchTts(texts: string[], opts: { slow?: boolean; voice?: string } = {}): void {
  if (ttsIsDown()) return; // the browser voice is used for now: don't ask the backend
  for (const text of texts) if (text.trim()) ttsSrc(text, opts).catch(() => {});
}

// When the backend can't make clips (Azure down, daily TTS limit, TTS off), the app uses the
// browser voice for a while instead of asking again for every chunk (lib/tts-pause.ts).
const ttsPause = createTtsPause();
export function markTtsDown(ms = TTS_ERROR_PAUSE_MS): void {
  ttsPause.mark(ms);
}
export function ttsIsDown(): boolean {
  return ttsPause.isDown();
}

// ---------- notebook ----------

export type NotebookCard = {
  id: string;
  word: string;
  kind: "pronunciation" | "vocab" | "saved";
  pos: string;
  ipa: string;
  meaning: string;
  exampleEn: string;
  exampleMine: boolean;
  exampleScore: number | null;
  context: string;
  lessonId: string | null;
  lessonTitle: string;
  band: number;
  misses: number;
  lastScore: number;
  intervalDays: number;
  reps: number;
  dueAt: string;
  createdAt: string;
};

export type SentenceVerdict = {
  usesTarget: boolean;
  meaningOk: boolean;
  grammarOk: boolean;
  natural: boolean;
  score: number;
  corrected: string;
  feedback: string;
};

export type NotebookSentence = {
  id: string;
  cardId: string;
  text: string;
  score: number;
  verdict: SentenceVerdict;
  accepted: boolean;
  pronScore: number | null;
  createdAt: string;
};

export type SpeakResult = { sentence: NotebookSentence; score: number; accuracy: number; fluency: number; words: WordScore[] | null; heard: string };

export const notebookQuery = {
  queryKey: queryKeys.notebook(),
  queryFn: async (): Promise<{ cards: NotebookCard[]; passScore: number }> => {
    const res = await apiFetch("/notebook");
    if (!res.ok) throw await errorFrom(res, t("notebook.err.load"));
    return res.json();
  },
};

export async function saveToNotebook(text: string, context = "", lessonId: string | null = null): Promise<{ card: NotebookCard; lookedUp: boolean }> {
  const res = await apiFetch("/notebook", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, context, lessonId }),
  });
  if (!res.ok) throw await errorFrom(res, t("notebook.err.save"));
  return res.json();
}

export const sentencesQuery = (cardId: string) => ({
  queryKey: queryKeys.notebookSentences(cardId),
  queryFn: async (): Promise<{ sentences: NotebookSentence[] }> => {
    const res = await apiFetch(`/notebook/${encodeURIComponent(cardId)}/sentences`);
    if (!res.ok) throw await errorFrom(res, t("notebook.err.load"));
    return res.json();
  },
});

export async function gradeSentence(cardId: string, text: string): Promise<NotebookSentence> {
  const res = await apiFetch(`/notebook/${encodeURIComponent(cardId)}/sentences`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw await errorFrom(res, t("notebook.err.grade"));
  return res.json();
}

export async function speakSentence(sentenceId: string, wav: Blob): Promise<SpeakResult> {
  const form = new FormData();
  form.append("audio", wav, "sentence.wav");
  const res = await apiFetch(`/notebook/sentences/${encodeURIComponent(sentenceId)}/speak`, { method: "POST", body: form });
  if (!res.ok) throw await errorFrom(res, translate(getLang(), "common.scoringFailed"));
  return res.json();
}
