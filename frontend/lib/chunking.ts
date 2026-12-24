// Thought groups (chunks) for speaking practice: where a speaker naturally pauses in a sentence.
// Rule based (no AI call), so it is instant and free; it is a guide, not the only right answer.
// Pure functions, no browser APIs, so the tests run in Node (scripts/chunking.test.mjs).

// A new clause usually starts a new group: break before these words.
const CLAUSE_STARTERS = new Set([
  "because", "although", "though", "while", "when", "whenever", "if", "unless", "since", "whereas",
  "which", "who", "whom", "whose", "where", "whether", "until", "once",
]);
// "and" / "but" start a group only when a new clause follows (not "salt and pepper").
const JOINERS = new Set(["and", "but"]);
const CLAUSE_OPENERS = new Set([
  "i", "you", "he", "she", "it", "we", "they", "there", "then", "this", "that", "these", "those",
  "i'm", "it's", "that's", "there's", "i've", "i'd", "i'll", "we're", "they're", "you're", "also", "now",
]);
// A long group may break before a preposition phrase.
const PREPOSITIONS = new Set([
  "in", "on", "at", "for", "with", "from", "about", "during", "without", "into", "through", "after",
  "before", "near", "around", "between", "across",
]);
// Never break right after these: they belong to the word that follows.
const NO_BREAK_AFTER = new Set([
  ...PREPOSITIONS, "by", "like", "all", "such", "mr", "mrs", "ms", "dr", "st", "prof",
  "a", "an", "the", "my", "your", "his", "her", "its", "our", "their", "this", "that", "these", "those",
  "of", "to", "and", "but", "or", "very", "really",
  "so", "too", "quite", "more", "most", "some", "any", "no", "every", "each", "lots", "lot", "kind", "sort",
  "than", "as", "rather", "not", "will", "would", "can", "could", "should", "must", "might", "may",
]);
// A full stop after these does not end a group ("Mr. Smith", "7 p.m. in the park", "e.g. novels"),
// unless a new sentence starts after it (a capital letter). Titles are always followed by a name.
const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "st", "prof", "vs", "approx", "e.g", "i.e", "a.m", "p.m"]);
const TITLES = new Set(["mr", "mrs", "ms", "dr", "st", "prof"]);
// When a group is too long it may only break before a word that starts a phrase.
const PHRASE_STARTS = new Set([
  ...PREPOSITIONS, "the", "a", "an", "my", "your", "his", "her", "our", "their", "to", "and", "but", "or",
]);
// "be" forms and verbs taking -ing: an -ing word after them belongs to them ("was raining", "enjoy reading").
const ING_VERB_BEFORE = new Set(["am", "is", "are", "was", "were", "be", "been", "being", "i'm", "it's", "he's", "she's", "we're", "they're", "you're", "keep", "kept", "start", "started", "stop", "stopped", "enjoy", "enjoyed", "like", "love", "hate", "go", "went", "goes", "prefer", "mind", "avoid", "finish", "miss", "suggest", "recommend", "consider"]);
// Common nouns and prepositions that end in -ing.
const ING_NOUNS = new Set(["thing", "something", "anything", "nothing", "everything", "morning", "evening", "during", "ceiling", "king", "spring", "string", "ring", "wedding", "building", "feeling", "meeting", "painting", "clothing", "ending", "beginning"]);

const MIN_BEFORE_CLAUSE = 2; // words a group needs before a clause word may start a new one
const MIN_BEFORE_PREP = 4; // ... before a preposition may start a new one
const MIN_BEFORE_ING = 5; // ... before an -ing phrase ("/ playing football") may start a new one
const MAX_GROUP = 7; // a group longer than this breaks at the next word that starts a phrase
const HARD_MAX = 12; // ... and at any allowed place once it reaches this
const ENDS_GROUP = /[,;:.!?…—–)"”]$/;

/** The word in lower case without surrounding punctuation ("Because," -> "because"). */
function bare(word: string): string {
  return word.toLowerCase().replace(/[’]/g, "'").replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
}

/** Punctuation at the end of the word closes its group, except the dot of an abbreviation
 * ("Mr.", "p.m.") or of initials ("U.S.") inside a sentence. `next` is the following word
 * ("" at the end): a capital there means a new sentence, so the dot ends the group after all. */
function endsGroup(word: string, next = ""): boolean {
  if (!ENDS_GROUP.test(word)) return false;
  if (!word.endsWith(".")) return true;
  const b = bare(word);
  const abbreviation = ABBREVIATIONS.has(b) || /^[a-z](\.[a-z])+$/.test(b);
  if (!abbreviation) return true;
  return !TITLES.has(b) && /^["“(]?[A-Z]/.test(next);
}

/** Splits text into thought groups. Joining the groups with spaces gives the text back
 * (with runs of whitespace made single). */
export function thoughtGroups(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const groups: string[][] = [];
  let cur: string[] = [];
  const close = () => {
    if (cur.length) groups.push(cur);
    cur = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const b = bare(w);
    const prev = cur.length ? bare(cur[cur.length - 1]) : "";
    const next = i + 1 < words.length ? bare(words[i + 1]) : "";
    const canBreak = cur.length > 0 && !NO_BREAK_AFTER.has(prev) && next !== "";
    if (canBreak) {
      const clause =
        (CLAUSE_STARTERS.has(b) && cur.length >= MIN_BEFORE_CLAUSE && !CLAUSE_STARTERS.has(prev)) ||
        (JOINERS.has(b) && CLAUSE_OPENERS.has(next) && cur.length >= MIN_BEFORE_CLAUSE);
      const prep = PREPOSITIONS.has(b) && cur.length >= MIN_BEFORE_PREP;
      const ing = b.length > 4 && b.endsWith("ing") && !ING_NOUNS.has(b) && !ING_VERB_BEFORE.has(prev) && cur.length >= MIN_BEFORE_ING;
      const tooLong = (cur.length >= MAX_GROUP && PHRASE_STARTS.has(b)) || cur.length >= HARD_MAX;
      if (clause || prep || ing || tooLong) close();
    }
    cur.push(w);
    if (endsGroup(w, words[i + 1])) close();
  }
  close();
  return mergeLoneWords(groups).map((g) => g.join(" "));
}

/** A one-word group without its own punctuation ("so", "too") joins the group before it, or
 * the one after it when it is first. "Yes," / "Well," stay alone: the comma marks the pause. */
function mergeLoneWords(groups: string[][]): string[][] {
  const out: string[][] = [];
  for (const g of groups) {
    const prev = out[out.length - 1];
    // "X": a group that was closed after an abbreviation was closed because a sentence started.
    if (prev && g.length === 1 && !endsGroup(prev[prev.length - 1], "X") && !endsGroup(g[0], "X")) {
      prev.push(g[0]);
    } else if (prev && prev.length === 1 && !endsGroup(prev[0], "X")) {
      out[out.length - 1] = [...prev, ...g];
    } else out.push([...g]);
  }
  return out;
}

/** Time (ms) to leave after a group so the learner can say it back: about the time it takes
 * to say it at a calm pace, plus a moment to start. */
export function repeatGapMs(group: string): number {
  const words = group.split(/\s+/).filter(Boolean).length;
  return 700 + words * 420;
}
