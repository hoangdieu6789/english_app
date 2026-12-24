import { interruptSpeech } from "@/lib/chunk-player";
import { markTtsDown, playTts, prefetchTts, stopTts, takeTtsTurn, ttsIsDown, unlockAudio } from "@/lib/listening-api";
import { pickEnglishVoice, splitForTts } from "@/lib/voice-pick";

// Two voices:
// - speakNatural: Azure neural voice (en-US Ava) through the backend's cached /api/tts. Sounds like
//   a person; the first play of a new sentence waits for the clip (prefetchTts avoids that).
// - speakEnglish / speakEnglishAsync: the browser's own voice, no backend. On a Mac it would be
//   "Samantha" (old, robotic) unless we pick a better one, so we choose the most natural English
//   voice the device has (Edge/Chrome online neural voices, Apple premium/enhanced voices).

/** The most natural English voice the browser has (null: let the browser choose). */
function bestVoice(): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return pickEnglishVoice(window.speechSynthesis.getVoices());
}

// Chrome loads the voice list after the page; ask once early so it is ready on the first click.
if (typeof window !== "undefined" && "speechSynthesis" in window) {
  window.speechSynthesis.getVoices();
}

function utteranceFor(text: string, rate: number): SpeechSynthesisUtterance {
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = bestVoice();
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang ?? "en-US";
  utterance.rate = rate;
  return utterance;
}

// Browser-native TTS for "listen to the reference sentence" — no backend
// call needed, works entirely client-side via SpeechSynthesis.
export function speakEnglish(text: string, rate = 0.9) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

  interruptSpeech(); // a chunk-by-chunk player stops instead of skipping ahead
  stopTts(); // and an Azure clip (notebook, listening, pairs) stops too: one voice at a time
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utteranceFor(text, rate));
}

// Chrome can lose the end event of an utterance nothing refers to (garbage collected).
let current: SpeechSynthesisUtterance | null = null;

/** Speaks and resolves when the speech ends (also when it is stopped or fails), so a caller can
 * play several pieces one after another (chunk-by-chunk practice). Rejects when the browser
 * has no speech at all. A timeout also resolves it: some voices never fire the end event. */
export function speakEnglishAsync(text: string, rate = 0.85): Promise<void> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return Promise.reject(new Error("speech synthesis not available"));
  }
  return new Promise((resolve) => {
    const utterance = utteranceFor(text, rate);
    const words = text.split(/\s+/).filter(Boolean).length;
    const timer = setTimeout(done, 3000 + (words * 600) / rate);
    function done() {
      clearTimeout(timer);
      if (current === utterance) current = null;
      resolve();
    }
    utterance.onend = done;
    utterance.onerror = done;
    current = utterance;
    window.speechSynthesis.speak(utterance);
  });
}

/** Stops any speech now (a pending speakEnglishAsync resolves). */
export function stopSpeaking() {
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}

/**
 * Says the text in the natural Azure voice; resolves when it has been said or was stopped.
 * Long text is played in pieces of at most 300 characters (the backend's limit), at sentence ends.
 * If the backend can't make the clip (offline, TTS turned off), the browser voice says it instead.
 * own: called by a player that owns the speech queue (chunk practice): its clips don't stop it.
 * Call it straight from a click handler (it unlocks audio for iOS before anything async).
 */
export async function speakNatural(text: string, opts: { slow?: boolean; own?: boolean } = {}): Promise<void> {
  await speakNaturalDone(text, opts);
}

/** speakNatural that tells how it ended: true when the text was said to the end, false when it
 * was stopped or another clip / voice took over (also for the browser voice: it takes a turn in
 * the app's one clip slot, and any newer clip, voice or stopTts ends that turn).
 * For players that go on with something else afterwards ("sample, then your recording"). */
export async function speakNaturalDone(text: string, opts: { slow?: boolean; own?: boolean } = {}): Promise<boolean> {
  unlockAudio();
  const pieces = splitForTts(text);
  const browserVoice = async (rest: string[]) => {
    // Without own this stops the clip, the browser voice and a chunk player (as before); with
    // own it only ends the owner's previous turn. Either way the turn tells if we were superseded.
    const turn = takeTtsTurn({ keepOwner: opts.own });
    await speakEnglishAsync(rest.join(" "), opts.slow ? 0.7 : 0.9).catch(() => {});
    return turn.current();
  };
  if (ttsIsDown()) return browserVoice(pieces);
  for (let i = 0; i < pieces.length; i++) {
    if (i + 1 < pieces.length) prefetchTts([pieces[i + 1]], { slow: opts.slow }); // no gap between pieces
    let finished: boolean;
    try {
      finished = await playTts(pieces[i], { slow: opts.slow, keepOwner: opts.own || i > 0 });
    } catch (e) {
      // The clip could not be made (remember it for a minute) or not played (e.g. the browser
      // blocked sound): say the rest with the browser voice.
      if (!(e instanceof DOMException && e.name === "NotAllowedError")) markTtsDown();
      return browserVoice(pieces.slice(i));
    }
    if (!finished) return false; // stopped, or someone else started speaking
  }
  return true;
}
