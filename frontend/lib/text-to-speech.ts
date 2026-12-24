import { interruptSpeech } from "@/lib/chunk-player";
import { stopTts } from "@/lib/listening-api";

// Browser-native TTS for "listen to the reference sentence" — no backend
// call needed, works entirely client-side via SpeechSynthesis.
export function speakEnglish(text: string, rate = 0.9) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

  interruptSpeech(); // a chunk-by-chunk player stops instead of skipping ahead
  stopTts(); // and an Azure clip (notebook, listening, pairs) stops too: one voice at a time
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  utterance.rate = rate;
  window.speechSynthesis.speak(utterance);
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
    const utterance = new SpeechSynthesisUtterance(text);
    const words = text.split(/\s+/).filter(Boolean).length;
    const timer = setTimeout(done, 3000 + (words * 600) / rate);
    function done() {
      clearTimeout(timer);
      if (current === utterance) current = null;
      resolve();
    }
    utterance.lang = "en-US";
    utterance.rate = rate;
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
