# Mouth-shape guide

Page `/sounds` (nav: "Mouth shapes" / "Khẩu hình"). It shows how to say every English sound the app scores
(all Azure en-US phonemes in `frontend/lib/phonemes.ts`), like ELSA or Rachel's English.

## Parts

| File | What |
| --- | --- |
| `lib/mouth-shapes.ts` | One articulation per sound (lips, jaw, tongue tip and body, voice, nose, airflow) and the geometry that turns it into two SVG views. No React; tested. |
| `lib/mouth-guide.ts` | Steps, the usual Vietnamese-speaker mistake, the fix (en + vi) and example words per sound. |
| `components/mouth-diagram.tsx` | Draws the front view (lips, teeth, tongue) and the side cut (lips, teeth, tongue, soft palate, air, voice). |
| `components/sound-guide.tsx` | The detail (`SoundGuide`) and the dialog (`SoundGuideDialog`, native `<dialog>`, a bottom sheet under 600px with safe-area padding; scroll lock while open; closing it stops the audio). |
| `components/sound-help-button.tsx` | The "How to say it" button (`SoundHelpButton`). Light: it loads the guide and dialog with `next/dynamic` on the first press (prefetch on hover / focus), so Practice, History and Pairs do not load the guide text up front. |
| `app/sounds/page.tsx` | Grid of all sounds by group, search, `?s=<phoneme>` opens a sound. |

The "How to say it" button sits next to weak sounds in the Practice result, in the word tips
(`components/word-tips.tsx`) and on the selected pair in `/pairs` (`/pairs?c=<id>` opens a pair).

## Rules

- Pictures are drawn from the parameters, never by hand per sound. Change a sound in `lib/mouth-shapes.ts`.
- Phonetics: General American. `npm run test:mouth` checks the facts that matter for learners
  (θ ð tongue between the teeth, f v teeth on the lip, p b m lips closed, w u rounded, r curled back
  and not touching, t d n l on the ridge, k g ŋ on the soft palate, nasals lower the soft palate,
  voiced/voiceless pairs differ only in voice) and that every sound has en + vi text.
- Lips: spread (i æ s j, start of eɪ), relaxed (ɪ ɛ ə ʌ ɑ), slightly rounded (ʊ ɔ ɝ r, start of oʊ),
  rounded and pushed out (u w ʃ ʒ tʃ dʒ, end of oʊ; the front view shows creases). The test checks that
  the lip fact of every picture says what the steps say.
- A `note` line under the steps says what the picture does not: light L only, curled R (bunched R also
  works), no puff after s or in weak syllables, American t between vowels.
- Diphthongs, glides (w, j) and affricates (tʃ, dʒ) move between two shapes: three loops, then stop,
  with a pause / play button. With `prefers-reduced-motion` both shapes are shown side by side.
- Colors are tokens. Teeth, tongue and the inside of the mouth use game tokens (`--ds-game-star`,
  `--ds-game-bad`, `--ds-game-castle`), the same in light and dark.
