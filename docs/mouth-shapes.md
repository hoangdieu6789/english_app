# Mouth-shape guide

Page `/sounds` (nav: "Mouth shapes" / "Khẩu hình"). It shows how to say every English sound the app scores
(all Azure en-US phonemes in `frontend/lib/phonemes.ts`), like ELSA or Rachel's English.

## Parts

| File | What |
| --- | --- |
| `lib/mouth-shapes.ts` | One articulation per sound (lips, jaw, tongue tip and body, voice, nose, airflow) and the geometry that turns it into two SVG views. No React; tested. |
| `lib/mouth-guide.ts` | Steps, the usual Vietnamese-speaker mistake, the fix (en + vi) and example words per sound. |
| `components/mouth-diagram.tsx` | Draws the front view (lips, teeth, tongue) and the side cut (lips, teeth, tongue, soft palate, air, voice). Two tabs: "2D pictures" (default) and "3D model". |
| `lib/mouth-3d.ts` | The 3D model as plain numbers: a half head cut down the middle, built from the same `Pose` as the 2D views (the cut face is the 2D side view), contact facts, lips from the front, camera rules. No three.js; tested. |
| `components/mouth-3d.tsx`, `components/mouth-3d-scene.ts` | The 3D tab (controls, labels, screen-reader text) and the three.js scene. Loaded only when the 3D tab is opened. |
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

## 3D model

- Same numbers as the 2D pictures: `buildModel(pose)` takes the pose the 2D views draw (also the blended
  pose while a sound moves), so the model can never disagree with them or with the steps.
  `npm run test:mouth3d` checks the facts in 3D (θ ð tip between the teeth, f v teeth on the lip,
  p b m lips closed all across, k g ŋ back of the tongue on the soft palate, r curled and not touching,
  l t d n tip on the ridge, u w rounded and pushed out, i spread, æ ɑ jaw open, nasals lower the soft
  palate) and that the cut face is the 2D side view.
- The tongue is narrow at the tip and as wide as the teeth behind it: for t s k its sides press on the
  side teeth; only /l/ lowers them (the air goes out over the sides, which the 2D view can only draw as a
  dashed line).
- Labels: each one sits on a part (`LABEL_PART`), just under the cut face, inside that part's outline and
  clear of every part painted in front of it (tested for every pose). The scene shows a label only when
  the first part a ray from the camera meets is the label's own part; otherwise it fades out (the tongue
  tip from the front, the ridge behind the face). The dot must also sit on its part 2 px around its
  middle (`dotHitOk`: no part in front, no edge of the part under the dot); if not, it may move up to
  4 px onto its part, else it fades. The check runs at once after a sound change.
- Label texts: `layoutTexts` in `lib/mouth-3d.ts` (pure, tested). From the top down each text takes the
  free spot nearest to its offset: never on another text, inside the box, off every point if it can be,
  leaders not crossing. If a text finds no spot, the label that matters least for the sound hides
  (`labelPriority`: the part its steps and description name most, e.g. the tongue tip for t d θ).
  The side and front offset tables blend over 16° around yaw 56, so texts slide instead of jumping.
  Checked in the browser at 360 px (41 sounds, about 20,000 views): no text on another.
- Vietnamese part names are the words the steps, tips and descriptions use ("Lợi trên", "Vòm mềm");
  a test keeps them the same.
- Parts are rounded slabs pushed sideways from their 2D outline (head, upper lip and palate, jaw, tongue,
  soft palate, cheek and throat walls, teeth along a dental arch). The lips close at the corners (the
  opening is an ellipse as wide as the 2D front view's).
- Loading: `mouth-diagram.tsx` imports `components/mouth-3d.tsx` by hand when the 3D tab opens (not with
  the guide text, never on Practice). A failed chunk or no WebGL shows a short note and the 2D pictures.
  The bundler keeps a failed chunk for the page's life, so the note asks the learner to reload.
- Cost: it draws only when something changes (pose, angle, size, theme) or during a move, never in a
  loop; pixel ratio at most 2 (read again when the page is zoomed or moves to another screen); marker
  buffers are filled in place during a move; nothing is drawn in a hidden tab; closing the tab or the guide frees every
  geometry and material and gives the WebGL context back; a lost context shows a note and comes back.
- Controls: drag, arrow keys, Home, preset angles (side, 3/4, front; a radio group), reset, labels on/off.
  The model box is `role="application"`; its name says the arrow keys turn it and the angle buttons do
  the same. Touch: the canvas takes every touch (`touch-action: none`); a swipe that starts sideways
  turns the model (then up and down turn it too), one that starts up or down scrolls the guide.
  With `prefers-reduced-motion`: no animation and no camera easing; moving sounds get a Start / End switch (a radio group).
- Colours are read from the tokens (`readMouthColors`) and read again when the theme, palette or contrast
  changes.
