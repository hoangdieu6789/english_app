// Sample voice: the Azure voice that reads sample sentences (Practice Listen and Listen slowly,
// chunk practice, the answer coach). The learner picks it in Settings; it is saved per learner
// (PUT /api/settings/sample-voice, read from GET /api/auth/me as sampleVoice). The list must
// match backend/internal/service/sample_voice.go (and the CHECK in migration 000020).
// Pure helpers: npm run test:sample-voice.

export type SampleVoice = {
  id: string; // the Azure voice name, sent as /api/tts?voice=
  name: string; // shown to the learner
  accent: "us" | "uk";
  gender: "female" | "male";
};

export const SAMPLE_VOICES: readonly SampleVoice[] = [
  { id: "en-US-AvaMultilingualNeural", name: "Ava", accent: "us", gender: "female" },
  { id: "en-US-AndrewMultilingualNeural", name: "Andrew", accent: "us", gender: "male" },
  { id: "en-GB-SoniaNeural", name: "Sonia", accent: "uk", gender: "female" },
  { id: "en-GB-RyanNeural", name: "Ryan", accent: "uk", gender: "male" },
];

/** The backend's default voice (service.TTSDefaultVoice). */
export const DEFAULT_SAMPLE_VOICE = SAMPLE_VOICES[0].id;

/** The learner's voice, or the default when missing or unknown (older API, not loaded yet). */
export function sampleVoiceOf(voice: string | null | undefined): string {
  return SAMPLE_VOICES.some((v) => v.id === voice) ? (voice as string) : DEFAULT_SAMPLE_VOICE;
}

/** The ?voice= value for /api/tts: "" for the default voice, so its clips keep the same URL
 * (and the same browser and backend cache) as clips asked for without a voice. */
export function ttsVoiceParam(voice: string | null | undefined): string {
  const v = sampleVoiceOf(voice);
  return v === DEFAULT_SAMPLE_VOICE ? "" : v;
}

/** The short sentence the preview button says. */
export function previewText(v: SampleVoice): string {
  return `Hi, I'm ${v.name}. I can read the sample sentences for you.`;
}

/** Saving the voice in Settings: one PUT at a time, and the latest choice wins. Quick arrow
 * keys pick several voices while a save is still in flight: the newest one waits in `pending`
 * (older waiting ones are dropped) and is saved when the save in flight ends. */
export type VoiceSave = { saving: string | null; pending: string | null };

export const NO_VOICE_SAVE: VoiceSave = { saving: null, pending: null };

/** The voice shown as checked: the newest choice first, then the one being saved, then the saved one. */
export function shownVoice(s: VoiceSave, saved: string): string {
  return s.pending ?? s.saving ?? saved;
}

/** The learner picks voice v. start: the voice to PUT now (null: nothing to send now). */
export function chooseVoice(s: VoiceSave, v: string, saved: string): { next: VoiceSave; start: string | null } {
  if (s.saving == null) return v === saved ? { next: NO_VOICE_SAVE, start: null } : { next: { saving: v, pending: null }, start: v };
  return { next: { saving: s.saving, pending: v === s.saving ? null : v }, start: null };
}

/** The save in flight ended; saved: the server's voice now (the new one, or the old one if it
 * failed). start: the waiting voice to PUT next (null: done). */
export function voiceSaveDone(s: VoiceSave, saved: string): { next: VoiceSave; start: string | null } {
  if (s.pending == null || s.pending === saved) return { next: NO_VOICE_SAVE, start: null };
  return { next: { saving: s.pending, pending: null }, start: s.pending };
}

/** Roving focus in the voice radio group: the index an arrow / Home / End key moves to (it
 * wraps around), or null for any other key. */
export function nextVoiceIndex(index: number, key: string, count: number = SAMPLE_VOICES.length): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
