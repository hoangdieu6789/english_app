// Picking voices and cutting text for text to speech. No DOM and no imports, so node tests can
// run it (scripts/voice.test.mjs).

/** The parts of a SpeechSynthesisVoice we look at. */
export type VoiceInfo = { name: string; lang: string; localService?: boolean; default?: boolean };

// macOS ships joke and old voices under en-US ("Bubbles", "Zarvox", "Fred"...): never use them.
const NOVELTY = new Set(
  [
    "albert", "bad news", "bahh", "bells", "boing", "bubbles", "cellos", "good news", "jester", "organ",
    "superstar", "trinoids", "whisper", "wobble", "zarvox", "fred", "junior", "ralph", "kathy",
    "grandma", "grandpa", "rocko", "eddy", "flo", "reed", "sandy", "shelley",
  ],
);

function baseName(name: string): string {
  return name.toLowerCase().replace(/\s*\(.*\)\s*$/, "").trim();
}

/** Higher is more natural; -1 means never use it. */
export function voiceScore(v: VoiceInfo): number {
  const lang = v.lang.replace("_", "-").toLowerCase();
  if (!lang.startsWith("en")) return -1;
  const name = v.name.toLowerCase();
  if (NOVELTY.has(baseName(v.name))) return -1;
  let s = 0;
  // Neural voices: Edge "Microsoft Ava Online (Natural)", Chrome "Google US English", Apple Premium/Enhanced.
  if (/natural|neural/.test(name)) s += 60;
  else if (/\bonline\b/.test(name)) s += 50;
  else if (/^google /.test(name)) s += 45;
  else if (/premium/.test(name)) s += 45;
  else if (/enhanced/.test(name)) s += 35;
  else if (/^(samantha|ava|allison|evan|nathan|zoe|susan|tom|daniel|serena|kate|oliver|karen|moira|tessa|aaron|nicky)\b/.test(name)) s += 10;
  // US first (the app teaches General American), then UK, then other English.
  if (lang === "en-us") s += 8;
  else if (lang === "en-gb") s += 5;
  else s += 1;
  return s;
}

/** The most natural English voice, or null (then the browser uses its default for the lang). */
export function pickEnglishVoice<V extends VoiceInfo>(voices: readonly V[]): V | null {
  let best: V | null = null;
  let bestScore = -1;
  for (const v of voices) {
    const s = voiceScore(v);
    if (s > bestScore) {
      best = v;
      bestScore = s;
    }
  }
  return bestScore >= 0 ? best : null;
}

/** Cuts text into pieces of at most `max` characters: at sentence ends first, then at commas,
 * then at spaces. Joined with single spaces they give the text back (spaces normalised). */
export function splitForTts(text: string, max = 300): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if ([...clean].length <= max) return [clean];
  const out: string[] = [];
  const push = (piece: string) => {
    const p = piece.trim();
    if (p) out.push(p);
  };
  for (const sentence of clean.split(/(?<=[.!?…])\s+/)) {
    if ([...sentence].length <= max) {
      push(sentence);
      continue;
    }
    let cur = "";
    for (const part of sentence.split(/(?<=[,;:])\s+|\s+/)) {
      const next = cur ? `${cur} ${part}` : part;
      if ([...next].length <= max) {
        cur = next;
      } else {
        push(cur);
        // One "word" longer than max: cut it into max-sized slices (keep all the text).
        const chars = [...part];
        while (chars.length > max) push(chars.splice(0, max).join(""));
        cur = chars.join("");
      }
    }
    push(cur);
  }
  // Join short neighbours back so a long answer is a few clips, not one per sentence.
  const merged: string[] = [];
  for (const p of out) {
    const last = merged[merged.length - 1];
    if (last && [...`${last} ${p}`].length <= max) merged[merged.length - 1] = `${last} ${p}`;
    else merged.push(p);
  }
  return merged;
}
