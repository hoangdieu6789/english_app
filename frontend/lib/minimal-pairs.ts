// Minimal pairs: two words that differ only in one sound (General American), grouped by the
// sound contrast. Hand-made for Vietnamese learners (lost final consonants, /θ/ /ð/, /ʃ/ /ʧ/,
// short and long vowels, /v/ /b/, /l/ /n/, /r/ /l/, clusters). Used by the /pairs page.
// Run the checks: npm run test:pairs
//
// Phoneme names are the Azure Pronunciation Assessment en-US set (lowercase, ARPAbet based),
// the same names the backend saves in phoneme_scores and lib/phonemes.ts maps to IPA.

/** Every phoneme name Azure en-US returns (docs: "SAPI" phoneme set for en-US; /h/ comes back as "h" or "hh"). */
export const AZURE_PHONEMES = [
  "aa", "ae", "ah", "ao", "aw", "ax", "ay", "eh", "er", "ey", "ih", "iy", "ow", "oy", "uh", "uw",
  "b", "ch", "d", "dh", "f", "g", "h", "hh", "jh", "k", "l", "m", "n", "ng", "p", "r", "s", "sh", "t",
  "th", "v", "w", "y", "z", "zh",
] as const;

export type AzurePhoneme = (typeof AZURE_PHONEMES)[number];

export type Sound = {
  /** Shown to the learner, without slashes. The same symbol lib/phonemes.ts gives the phoneme
   * (e.g. "θ", "ɛ", "i"), or a cluster that contains it (e.g. "st"). */
  ipa: string;
  phoneme: AzurePhoneme; // the Azure phoneme that is scored for this side
};

export type Contrast = {
  id: string;
  a: Sound;
  b: Sound;
  /**
   * Which match of the scored phoneme to read when a word has it more than once: "first" when the
   * contrast is at the start or middle of the words (treat: the first /t/; nine: the first /n/),
   * "last" when it is the final sound (kick: the last /k/). Words with the phoneme once give the
   * same score either way.
   */
  occurrence: "first" | "last";
  tip: { vi: string; en: string };
  /** [word with sound a, word with sound b] */
  pairs: [string, string][];
};

export const CONTRASTS: Contrast[] = [
  {
    id: "th-s",
    a: { ipa: "θ", phoneme: "th" },
    b: { ipa: "s", phoneme: "s" },
    occurrence: "first",
    tip: {
      vi: "/θ/: đặt đầu lưỡi giữa hai hàm răng rồi thổi hơi ra; /s/: lưỡi ở sau răng, không thò ra.",
      en: "/θ/: tongue tip between your teeth, blow air out; /s/: tongue behind your teeth.",
    },
    pairs: [["think", "sink"], ["thick", "sick"], ["thing", "sing"], ["thank", "sank"], ["theme", "seem"], ["thumb", "sum"], ["path", "pass"], ["mouth", "mouse"], ["faith", "face"]],
  },
  {
    id: "th-t",
    a: { ipa: "θ", phoneme: "th" },
    b: { ipa: "t", phoneme: "t" },
    occurrence: "first",
    tip: {
      vi: "/θ/: lưỡi thò nhẹ ra giữa răng và hơi đi ra liên tục; /t/: lưỡi chạm lợi trên rồi bật ra.",
      en: "/θ/: tongue between your teeth, air keeps flowing; /t/: tongue taps the ridge behind your top teeth.",
    },
    pairs: [["three", "tree"], ["thank", "tank"], ["thin", "tin"], ["thought", "taught"], ["theme", "team"], ["through", "true"], ["both", "boat"], ["math", "mat"]],
  },
  {
    id: "dh-d",
    a: { ipa: "ð", phoneme: "dh" },
    b: { ipa: "d", phoneme: "d" },
    occurrence: "first",
    tip: {
      vi: "/ð/: lưỡi giữa hai hàm răng, rung cổ họng (như /θ/ nhưng có tiếng); /d/: lưỡi chạm lợi trên rồi bật ra.",
      en: "/ð/: tongue between your teeth with voice (like /θ/ plus voice); /d/: tongue taps behind your top teeth.",
    },
    pairs: [["they", "day"], ["then", "den"], ["those", "doze"], ["though", "dough"], ["there", "dare"], ["breathe", "breed"], ["loathe", "load"]],
  },
  {
    id: "sh-s",
    a: { ipa: "ʃ", phoneme: "sh" },
    b: { ipa: "s", phoneme: "s" },
    occurrence: "first",
    tip: {
      vi: "/ʃ/: chu môi tròn ra trước, lưỡi lùi về sau (như \"suỵt\"); /s/: môi dẹt, đầu lưỡi gần răng.",
      en: "/ʃ/: round your lips and pull the tongue back (like \"shh\"); /s/: flat lips, tongue near your teeth.",
    },
    pairs: [["ship", "sip"], ["she", "see"], ["shoe", "sue"], ["shell", "sell"], ["sheet", "seat"], ["shave", "save"], ["short", "sort"], ["shock", "sock"], ["mesh", "mess"]],
  },
  {
    id: "ch-sh",
    a: { ipa: "tʃ", phoneme: "ch" },
    b: { ipa: "ʃ", phoneme: "sh" },
    occurrence: "first",
    tip: {
      vi: "/tʃ/: lưỡi chặn hơi lại rồi bật mạnh (\"t\" + \"sh\"); /ʃ/: hơi đi ra êm, không bị chặn.",
      en: "/tʃ/: stop the air with your tongue, then release (t + sh); /ʃ/: smooth air, no stop.",
    },
    pairs: [["chip", "ship"], ["cheap", "sheep"], ["chair", "share"], ["chop", "shop"], ["cheat", "sheet"], ["choose", "shoes"], ["watch", "wash"], ["match", "mash"], ["witch", "wish"]],
  },
  {
    id: "ae-eh",
    a: { ipa: "æ", phoneme: "ae" },
    b: { ipa: "ɛ", phoneme: "eh" },
    occurrence: "first",
    tip: {
      vi: "/æ/: há miệng rộng, kéo môi sang hai bên (giữa \"a\" và \"e\"); /ɛ/: miệng mở vừa, như \"e\" tiếng Việt.",
      en: "/æ/: open your mouth wide and spread your lips; /ɛ/: mouth half open.",
    },
    pairs: [["bad", "bed"], ["man", "men"], ["pan", "pen"], ["sad", "said"], ["bat", "bet"], ["had", "head"], ["land", "lend"], ["sand", "send"]],
  },
  {
    id: "ih-iy",
    a: { ipa: "ɪ", phoneme: "ih" },
    b: { ipa: "i", phoneme: "iy" },
    occurrence: "first",
    tip: {
      vi: "/ɪ/: ngắn và thả lỏng, nằm giữa \"i\" và \"ê\"; /i/: dài, kéo môi cười như \"i\" kéo dài.",
      en: "/ɪ/: short and relaxed; /i/: long, with your lips spread in a smile.",
    },
    pairs: [["ship", "sheep"], ["sit", "seat"], ["fill", "feel"], ["hit", "heat"], ["bit", "beat"], ["still", "steal"], ["rich", "reach"], ["list", "least"], ["lip", "leap"]],
  },
  {
    id: "uh-uw",
    a: { ipa: "ʊ", phoneme: "uh" },
    b: { ipa: "u", phoneme: "uw" },
    occurrence: "first",
    tip: {
      vi: "/ʊ/: ngắn, môi tròn nhẹ và thả lỏng; /u/: dài, chu môi tròn và căng như \"u\" kéo dài.",
      en: "/ʊ/: short, lips loosely rounded; /u/: long, lips tightly rounded.",
    },
    pairs: [["full", "fool"], ["pull", "pool"], ["look", "Luke"], ["nook", "nuke"], ["stood", "stewed"], ["could", "cooed"], ["wood", "wooed"], ["should", "shooed"]],
  },
  {
    id: "ah-aa",
    a: { ipa: "ʌ", phoneme: "ah" },
    b: { ipa: "ɑ", phoneme: "aa" },
    occurrence: "first",
    tip: {
      vi: "/ʌ/: ngắn, miệng mở vừa, gần \"ơ\" nhanh; /ɑ/: há miệng to, hạ lưỡi như \"a\".",
      en: "/ʌ/: short, mouth half open (like a quick \"uh\"); /ɑ/: open your mouth wide, tongue low.",
    },
    pairs: [["cut", "cot"], ["hut", "hot"], ["nut", "not"], ["luck", "lock"], ["cup", "cop"], ["shut", "shot"], ["rub", "rob"], ["duck", "dock"]],
  },
  {
    id: "v-b",
    a: { ipa: "v", phoneme: "v" },
    b: { ipa: "b", phoneme: "b" },
    occurrence: "first",
    tip: {
      vi: "/v/: răng trên chạm nhẹ môi dưới và rung; /b/: hai môi khép lại rồi bật ra.",
      en: "/v/: top teeth touch your lower lip, with voice; /b/: close both lips, then release.",
    },
    pairs: [["very", "berry"], ["vest", "best"], ["van", "ban"], ["vote", "boat"], ["vet", "bet"], ["veil", "bail"], ["vowel", "bowel"], ["curve", "curb"]],
  },
  {
    id: "p-b",
    a: { ipa: "p", phoneme: "p" },
    b: { ipa: "b", phoneme: "b" },
    occurrence: "first",
    tip: {
      vi: "/p/: bật hơi mạnh, không rung (đặt tay trước miệng thấy hơi phả ra); /b/: rung cổ họng, ít hơi.",
      en: "/p/: a puff of air, no voice (feel it on your hand); /b/: voiced, little air.",
    },
    pairs: [["pea", "bee"], ["pin", "bin"], ["pack", "back"], ["pie", "buy"], ["pet", "bet"], ["pull", "bull"], ["cap", "cab"], ["rope", "robe"]],
  },
  {
    id: "l-n",
    a: { ipa: "l", phoneme: "l" },
    b: { ipa: "n", phoneme: "n" },
    occurrence: "first",
    tip: {
      vi: "/l/: đầu lưỡi chạm lợi trên, hơi đi ra hai bên lưỡi, qua miệng; /n/: hơi đi ra qua mũi.",
      en: "/l/: tongue tip up, air goes out past the sides of the tongue; /n/: air goes out through your nose.",
    },
    pairs: [["light", "night"], ["low", "no"], ["lice", "nice"], ["lot", "not"], ["lame", "name"], ["lap", "nap"], ["line", "nine"], ["lock", "knock"]],
  },
  {
    id: "r-l",
    a: { ipa: "r", phoneme: "r" },
    b: { ipa: "l", phoneme: "l" },
    occurrence: "first",
    tip: {
      vi: "/r/: cuộn lưỡi về sau, không chạm vòm miệng, môi hơi tròn; /l/: đầu lưỡi chạm lợi trên.",
      en: "/r/: curl your tongue back without touching anything, lips a bit round; /l/: tongue tip touches the ridge.",
    },
    pairs: [["right", "light"], ["rice", "lice"], ["road", "load"], ["rock", "lock"], ["red", "led"], ["grass", "glass"], ["fry", "fly"], ["pray", "play"], ["crowd", "cloud"]],
  },
  {
    id: "s-z-end",
    a: { ipa: "s", phoneme: "s" },
    b: { ipa: "z", phoneme: "z" },
    occurrence: "last",
    tip: {
      vi: "Âm cuối /s/: chỉ có hơi, như tiếng rắn \"xì\"; /z/: rung cổ họng như tiếng ong \"zzz\", nguyên âm trước nó dài hơn.",
      en: "Final /s/: only air, like a snake; final /z/: voiced like a bee, and the vowel before it is longer.",
    },
    pairs: [["rice", "rise"], ["price", "prize"], ["place", "plays"], ["bus", "buzz"], ["peace", "peas"], ["ice", "eyes"], ["face", "phase"], ["niece", "knees"], ["loose", "lose"]],
  },
  {
    id: "t-d-end",
    a: { ipa: "t", phoneme: "t" },
    b: { ipa: "d", phoneme: "d" },
    occurrence: "last",
    tip: {
      vi: "Đừng bỏ âm cuối. /t/ cuối: ngắt hơi gọn, nguyên âm trước ngắn; /d/ cuối: có rung, nguyên âm trước dài hơn.",
      en: "Never drop the final sound. Final /t/: short vowel, a clean stop; final /d/: voiced, longer vowel.",
    },
    pairs: [["right", "ride"], ["seat", "seed"], ["cart", "card"], ["white", "wide"], ["heart", "hard"], ["coat", "code"], ["neat", "need"], ["bat", "bad"]],
  },
  {
    id: "t-k-end",
    a: { ipa: "t", phoneme: "t" },
    b: { ipa: "k", phoneme: "k" },
    occurrence: "last",
    tip: {
      vi: "Âm cuối /t/: đầu lưỡi chạm lợi trên; /k/: cuống lưỡi chạm vòm mềm phía sau. Phải nghe được âm cuối.",
      en: "Final /t/: tongue tip at the ridge behind your teeth; final /k/: back of the tongue at the back of your mouth.",
    },
    pairs: [["light", "like"], ["bite", "bike"], ["seat", "seek"], ["rate", "rake"], ["late", "lake"], ["coat", "coke"], ["pit", "pick"], ["kit", "kick"]],
  },
  {
    id: "s-st",
    a: { ipa: "s", phoneme: "s" },
    b: { ipa: "st", phoneme: "t" },
    occurrence: "first",
    tip: {
      vi: "/st/: nói /s/ rồi đến /t/ ngay, không chen nguyên âm (không nói \"sơ-tik\"); /s/: chỉ một âm.",
      en: "/st/: say /s/ and go straight into /t/, no vowel between them; /s/: just one sound.",
    },
    pairs: [["sick", "stick"], ["say", "stay"], ["sore", "store"], ["sun", "stun"], ["seem", "steam"], ["sing", "sting"], ["sack", "stack"], ["sill", "still"]],
  },
  {
    id: "tr-str",
    a: { ipa: "tr", phoneme: "t" },
    b: { ipa: "str", phoneme: "s" },
    occurrence: "first",
    tip: {
      vi: "/str/: ba âm liền nhau s-t-r, không thêm \"ơ\" ở giữa; /tr/: bắt đầu ngay bằng /t/.",
      en: "/str/: three sounds in a row (s-t-r) with no vowel between; /tr/: start straight with /t/.",
    },
    pairs: [["tray", "stray"], ["train", "strain"], ["trap", "strap"], ["treat", "street"], ["trip", "strip"], ["tripe", "stripe"], ["troll", "stroll"], ["tress", "stress"]],
  },
];

export type HardPhoneme = { phoneme: string; score: number };

export type RankedContrast = {
  contrast: Contrast;
  /** The learner's lower score of the two sounds, null without data. */
  weakest: number | null;
  /** The sound that has that score (shown as "your score for /θ/"). */
  weakSound: Sound | null;
};

/**
 * Contrasts ordered by the learner's weakest sounds: a contrast's weakness is the lowest score
 * among its two phonemes in `hard` (Progress API, weakest first). Contrasts with no data keep
 * the default order, after the ones with data.
 */
export function orderByWeakness(contrasts: Contrast[], hard: HardPhoneme[] | undefined): RankedContrast[] {
  const scores = new Map<string, number>();
  for (const h of hard ?? []) {
    const k = h.phoneme.toLowerCase();
    scores.set(k, Math.min(scores.get(k) ?? Infinity, h.score));
  }
  return contrasts
    .map((contrast, i) => {
      let weakest: number | null = null;
      let weakSound: Sound | null = null;
      for (const s of [contrast.a, contrast.b]) {
        const v = scores.get(s.phoneme);
        if (v !== undefined && (weakest === null || v < weakest)) {
          weakest = v;
          weakSound = s;
        }
      }
      return { contrast, weakest, weakSound, i };
    })
    .sort((x, y) => {
      if (x.weakest !== null && y.weakest !== null) return x.weakest - y.weakest || x.i - y.i;
      if (x.weakest !== null) return -1;
      if (y.weakest !== null) return 1;
      return x.i - y.i;
    })
    .map(({ contrast, weakest, weakSound }) => ({ contrast, weakest, weakSound }));
}

export type ListenRound = { pair: [string, string]; answer: 0 | 1 };

/** `n` rounds of "listen and choose": a pair and which of its two words is played. */
export function listenRounds(contrast: Contrast, n: number, rand: () => number = Math.random): ListenRound[] {
  const rounds: ListenRound[] = [];
  let pool: [string, string][] = [];
  for (let i = 0; i < n; i++) {
    // Go through every pair before one comes back (shuffled each time).
    if (pool.length === 0) {
      pool = shuffle(contrast.pairs, rand);
      // The next pair is popped from the end: never the pair of the round just before.
      const prev = rounds[rounds.length - 1]?.pair;
      if (pool.length > 1 && pool[pool.length - 1] === prev) [pool[0], pool[pool.length - 1]] = [pool[pool.length - 1], pool[0]];
    }
    const pair = pool.pop()!;
    rounds.push({ pair, answer: rand() < 0.5 ? 0 : 1 });
  }
  return rounds;
}

export function shuffle<T>(items: T[], rand: () => number = Math.random): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export type SayItem = { word: string; side: 0 | 1 };

/** Every word of the contrast once, shuffled ("say it" drill). */
export function sayItems(contrast: Contrast, rand: () => number = Math.random): SayItem[] {
  return shuffle(
    contrast.pairs.flatMap(([a, b]) => [{ word: a, side: 0 as const }, { word: b, side: 1 as const }]),
    rand,
  );
}

/**
 * The score of the target sound in a scored word: the first or last phoneme with that name (see
 * Contrast.occurrence). null when Azure gave no phonemes or none matched (then show the word
 * score). The /h/ sound matches both Azure names, "h" and "hh".
 */
export function targetSoundScore(phonemes: { phoneme: string; score: number }[], target: string, occurrence: Contrast["occurrence"]): number | null {
  const same = (p: string) => p === target || (p === "h" && target === "hh") || (p === "hh" && target === "h");
  const hits = phonemes.filter((p) => same(p.phoneme.toLowerCase()));
  if (hits.length === 0) return null;
  return (occurrence === "last" ? hits[hits.length - 1] : hits[0]).score;
}

/** Listening score: rounds minus the rounds missed, never below 0 (a round counts once). */
export function listenScore(rounds: number, missedRounds: Iterable<number>): number {
  return Math.max(0, rounds - new Set(missedRounds).size);
}
