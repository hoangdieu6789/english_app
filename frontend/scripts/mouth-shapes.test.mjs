// Mouth-shape guide: data completeness, phonetics of the shapes, geometry, text and search
// (lib/mouth-shapes.ts, lib/mouth-guide.ts, messages sounds.*). Run: npm run test:mouth
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GROUPS,
  GUIDE_SOUNDS,
  MOUTH_SOUNDS,
  RIDGE,
  UPPER_INCISOR_TIP,
  blendPose,
  cycleBlend,
  ROUND_OUT,
  ROUND_SLIGHT,
  frontGeometry,
  jawOutline,
  jawPoint,
  mouthSound,
  poseOf,
  roofY,
  sampleSmooth,
  shapeFacts,
  sideGeometry,
  tonguePoints,
} from "../lib/mouth-shapes.ts";
import { GUIDE, contrastsFor, guideEntry, searchSounds, soundsInGroup } from "../lib/mouth-guide.ts";
import { AZURE_TO_IPA, hasSoundGuide, phonemeToIpa } from "../lib/phonemes.ts";
import { AZURE_PHONEMES, CONTRASTS } from "../lib/minimal-pairs.ts";
import { sounds as viSounds } from "../lib/i18n/messages/vi/sounds.ts";
import { sounds as enSounds } from "../lib/i18n/messages/en/sounds.ts";

const shape = (p, i = 0) => mouthSound(p).shapes[i];
const pose = (p, i = 0) => poseOf(shape(p, i));
/** Gap between the tongue and the roof of the mouth (negative: through the roof). */
function minGap(p) {
  let min = Infinity;
  for (const [x, y] of sampleSmooth(tonguePoints(p), true, 24)) {
    const roof = roofY(x, p.velum);
    if (roof !== null && x <= 150) min = Math.min(min, y - roof);
  }
  return min;
}
const tipGap = (p) => p.tip[1] - roofY(p.tip[0]);

test("every Azure en-US phoneme (lib/phonemes.ts, lib/minimal-pairs.ts) has a mouth shape, and nothing else", () => {
  const azure = new Set([...Object.keys(AZURE_TO_IPA), ...AZURE_PHONEMES]);
  const have = new Set(MOUTH_SOUNDS.map((s) => s.phoneme));
  for (const p of azure) assert.ok(have.has(p), `no mouth shape for ${p}`);
  for (const p of have) assert.ok(azure.has(p), `${p} is not an Azure phoneme`);
  assert.equal(have.size, MOUTH_SOUNDS.length, "a phoneme is listed twice");
});

test("IPA labels are the lib/phonemes.ts symbols", () => {
  for (const s of MOUTH_SOUNDS) assert.equal(`/${s.ipa}/`, phonemeToIpa(s.phoneme), s.phoneme);
});

test("groups: diphthongs, glides and affricates move (two shapes), the rest hold one shape", () => {
  for (const s of MOUTH_SOUNDS) {
    assert.ok(GROUPS.includes(s.group), `${s.phoneme}: group ${s.group}`);
    const moves = s.group === "diphthong" || s.group === "affricate" || s.phoneme === "w" || s.phoneme === "y";
    assert.equal(s.shapes.length, moves ? 2 : 1, s.phoneme);
  }
  assert.deepEqual(soundsInGroup(GUIDE_SOUNDS, "diphthong").map((s) => s.phoneme).sort(), ["aw", "ay", "ey", "ow", "oy"]);
  assert.ok(!GUIDE_SOUNDS.some((s) => s.phoneme === "hh"), "hh is the same sound as h: shown once");
});

test("every guide sound has steps, the usual mistake, a fix (en + vi) and 3-4 example words", () => {
  const keys = new Set(Object.keys(GUIDE));
  for (const s of GUIDE_SOUNDS) {
    const e = guideEntry(s.phoneme);
    assert.ok(e, `no guide text for ${s.phoneme}`);
    keys.delete(s.phoneme);
    assert.ok(e.examples.length >= 3 && e.examples.length <= 4, `${s.phoneme}: ${e.examples.length} examples`);
    for (const w of e.examples) assert.match(w, /^[A-Za-z]{1,20}$/, `${s.phoneme}: "${w}"`);
    for (const lang of ["en", "vi"]) {
      const t = e.text[lang];
      assert.ok(t, `${s.phoneme}: no ${lang} text`);
      assert.ok(t.steps.length >= 2 && t.steps.length <= 4, `${s.phoneme} ${lang}: ${t.steps.length} steps`);
      for (const x of [...t.steps, t.mistake, t.fix]) assert.ok(x.trim().length > 8, `${s.phoneme} ${lang}: empty text`);
      if (t.note !== undefined) assert.ok(t.note.trim().length > 8, `${s.phoneme} ${lang}: empty note`);
    }
    assert.equal(!!e.text.en.note, !!e.text.vi.note, `${s.phoneme}: note in one language only`);
    // Same number of steps in both languages (they are translations).
    assert.equal(e.text.en.steps.length, e.text.vi.steps.length, `${s.phoneme}: steps differ between en and vi`);
    // Vietnamese text is Vietnamese (has Vietnamese letters), English text has none.
    assert.match(e.text.vi.steps.join(" "), /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i, `${s.phoneme}: vi steps not Vietnamese`);
    assert.doesNotMatch(e.text.en.steps.join(" "), /[ăđơư]/i, `${s.phoneme}: en steps contain Vietnamese`);
  }
  assert.deepEqual([...keys], [], "guide text for an unknown sound");
  assert.equal(guideEntry("HH"), guideEntry("h"));
});

test("phonetics: θ ð tongue tip between the teeth", () => {
  for (const p of ["th", "dh"]) {
    const q = pose(p);
    assert.equal(shape(p).tip, "dental");
    assert.ok(q.tip[0] < UPPER_INCISOR_TIP[0], `${p}: tip behind the upper teeth`);
    const lower = jawPoint([55, 92], q.jaw)[1];
    assert.ok(q.tip[1] > UPPER_INCISOR_TIP[1] && q.tip[1] < lower, `${p}: tip not between the incisors`);
    assert.ok(frontGeometry(q).tongue?.overTeeth, `${p}: front view hides the tongue tip`);
  }
});

test("phonetics: f v top teeth on the lower lip; p b m lips closed", () => {
  for (const p of ["f", "v"]) {
    const q = pose(p);
    const d = Math.hypot(q.lt[0] - UPPER_INCISOR_TIP[0], q.lt[1] - UPPER_INCISOR_TIP[1]);
    assert.ok(d < 2.5, `${p}: lower lip ${d.toFixed(1)} from the upper teeth`);
    assert.equal(shapeFacts(shape(p)).lips, "teethOnLip");
  }
  for (const p of ["p", "b", "m"]) {
    const q = pose(p);
    assert.ok(Math.abs(q.lt[1] - q.ulb[1]) < 0.5, `${p}: lips apart`);
    assert.ok(frontGeometry(q).closed, `${p}: front view open`);
  }
});

test("phonetics: rounded w u ʊ oʊ ʃ; spread i; neutral ə ɪ ɛ", () => {
  // Lax /ɪ/ /ɛ/: relaxed lips ("don't smile"), only the tense /i/ is spread.
  for (const p of ["ih", "eh"]) assert.equal(shapeFacts(shape(p)).lips, "neutral", `${p} lips`);
  assert.equal(shapeFacts(shape("iy")).lips, "spread");
  const neutralWidth = frontGeometry(pose("ax"));
  for (const p of ["w", "uw"]) assert.ok(shape(p).lips >= 0.9, `${p} not rounded`);
  for (const p of ["uh", "sh", "zh", "ch", "jh", "r"]) assert.ok(shape(p).lips > 0.3, `${p} not rounded`);
  assert.ok(shape("ow", 1).lips > shape("ow", 0).lips - 0.4, "oʊ ends rounded");
  assert.ok(shape("iy").lips <= -0.8, "i not spread");
  assert.ok(Math.abs(shape("ax").lips) < 0.2 && shape("ax").height === 0.5 && shape("ax").front === 0.5, "ə not neutral");
  // Rounded lips are narrower from the front than relaxed ones; spread are wider.
  const width = (g) => Number(g.lips.match(/^M([\d.]+)/)[1]);
  assert.ok(width(frontGeometry(pose("uw"))) > width(neutralWidth), "u not narrower than ə");
  assert.ok(width(frontGeometry(pose("iy"))) < width(neutralWidth), "i not wider than ə");
});

test("phonetics: r ɝ tongue tip curled back, not touching; t d n l on the ridge; s z close to it", () => {
  for (const p of ["r", "er"]) {
    const q = pose(p);
    assert.equal(shape(p).tip, "retroflex");
    assert.ok(q.curl === 1 && q.tip[0] > RIDGE[0] + 8, `${p}: tip not back`);
    assert.ok(tipGap(q) >= 4, `${p}: tip touches the roof`);
    assert.ok(minGap(q) > 1.5, `${p}: tongue touches the roof`);
  }
  for (const p of ["t", "d", "n", "l"]) assert.ok(Math.abs(tipGap(pose(p))) <= 1.2, `${p}: tip not on the ridge (${tipGap(pose(p)).toFixed(1)})`);
  for (const p of ["s", "z"]) {
    const g = tipGap(pose(p));
    assert.ok(g >= 2 && g <= 5, `${p}: gap ${g.toFixed(1)}`);
  }
  for (const p of ["sh", "zh"]) assert.ok(pose(p).tip[0] > pose("s").tip[0] + 4, `${p}: tip not behind the /s/ place`);
});

test("phonetics: k g ŋ back of the tongue on the soft palate; nasals lower the soft palate", () => {
  for (const p of ["k", "g", "ng"]) {
    const q = pose(p);
    assert.ok(minGap(q) <= 1.5, `${p}: no contact (${minGap(q).toFixed(1)})`);
    assert.equal(shape(p).tip, "low");
    assert.ok(q.body[0] > 110, `${p}: contact not at the back`);
  }
  for (const s of MOUTH_SOUNDS) for (const sh of s.shapes) assert.equal(poseOf(sh).velum, s.group === "nasal" ? 1 : 0, s.phoneme);
});

test("phonetics: the tongue never goes through the roof; only contact sounds touch it", () => {
  const contact = new Set(["t", "d", "n", "l", "k", "g", "ng", "ch", "jh"]);
  // tʃ dʒ start like /t/ but a bit further back, still touching.
  for (const p of ["ch", "jh"]) {
    const q = pose(p, 0);
    assert.ok(q.tip[0] >= pose("t").tip[0] + 3, `${p}: start not behind the /t/ place`);
    assert.ok(Math.abs(tipGap(q)) <= 1, `${p}: start not touching (${tipGap(q).toFixed(1)})`);
    assert.equal(shapeFacts(shape(p, 0)).tongue, "tipBehindRidgeTouch");
  }
  for (const s of MOUTH_SOUNDS) {
    s.shapes.forEach((sh, i) => {
      const g = minGap(poseOf(sh));
      assert.ok(g > -1.5, `${s.phoneme}#${i}: tongue through the roof (${g.toFixed(1)})`);
      const touches = sh.tip === "alveolar" || sh.tip === "postalveolarStop" || sh.velar;
      if (!touches) assert.ok(g > 1, `${s.phoneme}#${i}: touches the roof (${g.toFixed(1)})`);
      if (touches) assert.ok(contact.has(s.phoneme), `${s.phoneme}: unexpected contact`);
    });
  }
});

test("phonetics: voiced and voiceless partners differ only in voice", () => {
  const pairs = [["p", "b"], ["t", "d"], ["k", "g"], ["f", "v"], ["th", "dh"], ["s", "z"], ["sh", "zh"], ["ch", "jh"]];
  for (const [a, b] of pairs) {
    const [sa, sb] = [mouthSound(a), mouthSound(b)];
    assert.equal(sa.shapes.length, sb.shapes.length);
    sa.shapes.forEach((x, i) => {
      assert.equal(x.voiced, false, `${a} voiced`);
      assert.equal(sb.shapes[i].voiced, true, `${b} voiceless`);
      assert.deepEqual({ ...x, voiced: true }, sb.shapes[i], `${a}/${b} differ in more than voice`);
    });
  }
  for (const p of ["m", "n", "ng", "l", "r", "w", "y", "iy", "aa", "ax"]) assert.ok(shape(p).voiced, `${p} voiceless`);
  assert.ok(!shape("h").voiced && shape("h").air === "glottal");
});

test("phonetics: vowel chart (height, frontness, jaw)", () => {
  assert.ok(shape("iy").front > 0.8 && shape("uw").front < 0.3, "i front, u back");
  assert.ok(shape("iy").height > 0.9 && shape("aa").height < 0.1, "i high, ɑ low");
  const jaw = ["iy", "ih", "eh", "ae"].map((p) => shape(p).jaw);
  for (let i = 1; i < jaw.length; i++) assert.ok(jaw[i] > jaw[i - 1], "jaw opens from i to æ");
  assert.ok(shape("aa").jaw >= Math.max(...MOUTH_SOUNDS.map((s) => s.shapes[0].jaw)), "ɑ has the widest jaw");
  // Diphthongs end higher than they start.
  for (const p of ["ey", "ay", "oy", "aw", "ow"]) assert.ok(shape(p, 1).height > shape(p, 0).height, `${p} does not rise`);
});

// The words of the steps (en) that describe the lips -> the lip fact the picture must show.
function lipWordsOf(step) {
  const x = step.toLowerCase().replace(/don't push them out|your teeth never touch your lip/g, "");
  if (/press your lips together|close your lips|lips closed/.test(x)) return "closed";
  if (/teeth (lightly )?(to|on) your lower lip/.test(x)) return "teethOnLip";
  if (/don't smile|relax(ed)? (your )?lips|lips (relaxed|neutral|relax)|relax everything: lips/.test(x)) return "neutral";
  if (/round(ed)?[^.;]*(loosely|slightly|a little|lightly)|(loosely|slightly|lightly) round(ed)?/.test(x)) return "rounded";
  if (/push(ed)? (them|your lips) (out|forward)|lips pushed out|small circle|lips tightly|rounder/.test(x)) return "roundedOut";
  if (/spread|smile/.test(x)) return "spread";
  if (/\blips?\b/.test(x) && !/as for|as in|like \//.test(x)) return "unknown";
  return null;
}

test("lips: the picture's lip fact says what the steps say, for every sound", () => {
  let checked = 0;
  for (const s of GUIDE_SOUNDS) {
    guideEntry(s.phoneme).text.en.steps.forEach((step, i) => {
      const want = lipWordsOf(step);
      if (!want) return;
      assert.notEqual(want, "unknown", `${s.phoneme}: steps talk about the lips in words the check does not know: \"${step}\"`);
      // Moving sounds: the first step (or "Start ...") is the start shape, a "Glide ..." step the end shape.
      let k = 0;
      if (s.shapes.length === 2 && i > 0) {
        assert.match(step, /glide|while|into/i, `${s.phoneme}: which shape does \"${step}\" describe?`);
        k = 1;
      }
      assert.equal(shapeFacts(s.shapes[k]).lips, want, `${s.phoneme}#${k}: steps say ${want} (\"${step}\"), the picture says ${shapeFacts(s.shapes[k]).lips}`);
      checked++;
    });
  }
  assert.ok(checked >= 25, `only ${checked} lip steps checked`);
});

test("lips: slightly rounded (ʊ ɔ ɝ r) and rounded and pushed out (u w ʃ ʒ tʃ dʒ, end of oʊ) are two facts and look different", () => {
  const out = [["uw", 0], ["w", 0], ["ow", 1], ["sh", 0], ["zh", 0], ["ch", 0], ["jh", 0], ["ch", 1], ["jh", 1]];
  const slight = [["uh", 0], ["ao", 0], ["er", 0], ["r", 0], ["ow", 0], ["oy", 0], ["aw", 1]];
  for (const [p, i] of out) {
    assert.ok(shape(p, i).lips >= ROUND_OUT, `${p}#${i}: ${shape(p, i).lips}`);
    assert.equal(shapeFacts(shape(p, i)).lips, "roundedOut", `${p}#${i}`);
    const g = frontGeometry(pose(p, i));
    assert.ok(g.pucker > 0.9 && g.creases.length > 20, `${p}#${i}: front view not puckered`);
  }
  for (const [p, i] of slight) {
    assert.ok(shape(p, i).lips >= ROUND_SLIGHT && shape(p, i).lips < ROUND_OUT - 0.1, `${p}#${i}: ${shape(p, i).lips}`);
    assert.equal(shapeFacts(shape(p, i)).lips, "rounded", `${p}#${i}`);
    const g = frontGeometry(pose(p, i));
    assert.equal(g.pucker, 0, `${p}#${i}: slightly rounded lips drawn puckered`);
    assert.equal(g.creases, "", `${p}#${i}`);
  }
  // From the front: pushed out narrower than slightly rounded, narrower than relaxed; from the
  // side the lips stick out further.
  const width = (p) => 160 - 2 * Number(frontGeometry(pose(p)).lips.match(/^M([\d.]+)/)[1]);
  assert.ok(width("uw") < width("uh") - 10 && width("uh") < width("ax") - 10, `widths u ${width("uw")}, ʊ ${width("uh")}, ə ${width("ax")}`);
  assert.ok(pose("uh").ulf[0] - pose("uw").ulf[0] >= 3, "side view: u lips not further out than ʊ");
  // The words differ in both languages.
  for (const m of [enSounds, viSounds]) assert.notEqual(m["sounds.desc.lips.rounded"], m["sounds.desc.lips.roundedOut"]);
  assert.match(enSounds["sounds.desc.lips.rounded"], /slightly/);
});

/** True when two segments cross (touching at a shared end does not count). */
function crosses([a, b], [c, d]) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
function selfCrossing(poly) {
  const n = poly.length;
  const seg = (i) => [poly[i], poly[(i + 1) % n]];
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // neighbours through the closing segment
      if (crosses(seg(i), seg(j))) return [i, j];
    }
  }
  return null;
}

test("geometry: the chin and neck outline never crosses itself (also with the jaw wide open)", () => {
  for (const s of MOUTH_SOUNDS) {
    s.shapes.forEach((sh, i) => {
      for (const jaw of [sh.jaw, 1]) {
        const hit = selfCrossing(jawOutline(poseOf({ ...sh, jaw })));
        assert.equal(hit, null, `${s.phoneme}#${i} jaw ${jaw}: outline crosses itself at segments ${hit}`);
      }
    });
  }
  // The chin stays in front of the neck: the lowest chin point is left of the neck join.
  for (const p of ["ae", "aa", "ao"]) {
    const q = jawOutline(pose(p));
    const chin = q.reduce((a, b) => (b[0] < a[0] ? b : a));
    assert.ok(chin[0] < 40, `${p}: chin at ${chin}`);
  }
});

test("geometry: opening the jaw lowers the chin; every sound draws without NaN, inside the pictures", () => {
  assert.ok(jawPoint([55, 92], 1)[1] > jawPoint([55, 92], 0)[1] + 20);
  for (const s of MOUTH_SOUNDS) {
    s.shapes.forEach((sh, i) => {
      const q = poseOf(sh);
      const side = sideGeometry(q, sh.air);
      const front = frontGeometry(q);
      const all = JSON.stringify({ side, front });
      assert.doesNotMatch(all, /NaN|undefined|Infinity/, `${s.phoneme}#${i}`);
      for (const k of ["head", "upper", "velum", "jaw", "upperTooth", "lowerTooth", "tongue"]) assert.ok(side[k].length > 10, `${s.phoneme}: ${k}`);
      if (sh.air === "nasal") assert.ok(side.nose && side.block, `${s.phoneme}: nasal air or block missing`);
      if (sh.air === "stop") assert.ok(side.block && side.noise, `${s.phoneme}: stop block or burst missing`);
      // Front view coordinates stay inside viewBox 0 0 160 100.
      for (const m of front.lips.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)) {
        const [x, y] = [Number(m[1]), Number(m[2])];
        assert.ok(x >= 0 && x <= 160 && y >= 0 && y <= 100, `${s.phoneme}#${i}: front point ${x},${y} outside`);
      }
    });
  }
});

test("animation: blending goes from the first shape to the second and back", () => {
  const [a, b] = [pose("ay", 0), pose("ay", 1)];
  const near = (x, y) => assert.deepEqual(JSON.stringify(x, (k, v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v)), JSON.stringify(y, (k, v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v)));
  near(blendPose(a, b, 0), a);
  near(blendPose(a, b, 1), b);
  const mid = blendPose(a, b, 0.5);
  assert.ok(mid.jaw < a.jaw && mid.jaw > b.jaw);
  assert.equal(cycleBlend(0), 0);
  assert.equal(cycleBlend(0.6), 1);
  assert.ok(cycleBlend(0.35) > 0 && cycleBlend(0.35) < 1);
  assert.equal(cycleBlend(1), 0);
});

test("messages: the same keys in en and vi, and a word for every fact the pictures show", () => {
  assert.deepEqual(Object.keys(enSounds).sort(), Object.keys(viSounds).sort());
  for (const m of [enSounds, viSounds]) {
    for (const v of Object.values(m)) assert.ok(v.trim(), "empty message");
    for (const g of GROUPS) assert.ok(m[`sounds.group.${g}`], `sounds.group.${g}`);
    for (const s of MOUTH_SOUNDS) {
      for (const sh of s.shapes) {
        const f = shapeFacts(sh);
        for (const k of [`lips.${f.lips}`, `jaw.${f.jaw}`, `tongue.${f.tongue}`, `voice.${f.voice}`, `air.${f.air}`, ...(f.back ? [`back.${f.back}`] : [])]) {
          assert.ok(m[`sounds.desc.${k}`], `sounds.desc.${k}`);
        }
      }
    }
  }
});

test("guide text: GA facts the steps and examples must get right", () => {
  const t = guideEntry("t");
  assert.ok(!t.examples.includes("water"), "t: water has a flap in American English, not a /t/");
  assert.match(t.text.en.note, /between vowels/i);
  assert.match(t.text.en.note, /quick d/i);
  assert.match(t.text.vi.note, /water/);
  // The puff (aspiration): no puff after s or in a weak syllable, so those words are not examples
  // of the puff, and the note says so.
  for (const p of ["p", "t", "k"]) {
    const e = guideEntry(p);
    for (const w of e.examples) {
      assert.doesNotMatch(w, /^s[ptk]/, `${p}: ${w} has no puff (after s)`);
      assert.ok(!["happy", "stop", "school", "sky", "spin", "water", "city"].includes(w), `${p}: ${w} is not an example of the puff`);
    }
    assert.match(e.text.en.note, /no puff after s/i, `${p}: aspiration note`);
  }
  for (const p of ["ch", "jh"]) assert.match(guideEntry(p).text.en.steps[0], /further back/);
  for (const p of ["r", "er"]) assert.match(guideEntry(p).text.en.note, /bunched/i);
  assert.match(guideEntry("l").text.en.note, /light L/);
  assert.match(guideEntry("g").text.en.mistake, /soft Vietnamese/);
  assert.equal(enSounds["sounds.pairs"].includes("Practise"), false, "US spelling: Practice");
  assert.equal(enSounds["sounds.pairLink"].includes("Practise"), false, "US spelling: Practice");
});

test("the light \"How to say it\" check agrees with the guide (no guide text loaded for it)", () => {
  for (const p of [...Object.keys(AZURE_TO_IPA), "HH", "Th"]) assert.equal(hasSoundGuide(p), !!guideEntry(p) && !!mouthSound(p), p);
  assert.equal(hasSoundGuide("xx"), false);
  assert.equal(hasSoundGuide("constructor"), false);
});

test("search: by symbol, Azure name or example word", () => {
  const ids = (q) => searchSounds(GUIDE_SOUNDS, q).map((s) => s.phoneme);
  assert.ok(ids("θ").includes("th"));
  assert.ok(ids("/θ/").includes("th"));
  assert.deepEqual(ids("TH").sort(), ["dh", "th"], "th: /θ/ and /ð/ only");
  assert.ok(ids("ʊ").includes("uh") && ids("ʊ").includes("aw") === false, "a single symbol matches that sound");
  assert.ok(ids("aɪ").includes("ay"));
  assert.ok(ids("think").includes("th"));
  assert.deepEqual(ids("qqq"), []);
  // A single vowel letter finds the sounds it usually spells.
  for (const [q, want] of [["a", ["ae", "ey", "aa"]], ["e", ["eh", "iy"]], ["o", ["aa", "ow"]], ["u", ["ah", "uw", "uh"]]]) {
    for (const p of want) assert.ok(ids(q).includes(p), `${q}: ${p} missing`);
    assert.ok(ids(q).length <= 5, `${q}: too many (${ids(q)})`);
  }
  assert.equal(ids("  ").length, GUIDE_SOUNDS.length);
});

test("pair drills: every sound in a minimal pair links to it", () => {
  for (const c of CONTRASTS) {
    for (const s of [c.a, c.b]) assert.ok(contrastsFor(s.phoneme, CONTRASTS).some((x) => x.id === c.id), `${s.phoneme} -> ${c.id}`);
  }
  assert.ok(contrastsFor("th", CONTRASTS).length >= 2);
  assert.deepEqual(contrastsFor("oy", CONTRASTS), []);
});
