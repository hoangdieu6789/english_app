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
