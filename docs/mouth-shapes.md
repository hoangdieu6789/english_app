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
| `components/mouth-3d-slab.ts`, `components/mouth-3d-dots.ts` | The rounded slab of each part, and the label-dot check (rays, where each dot goes). No DOM: `npm run test:mouth3d` builds the same meshes and runs the same check. |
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
  the middle of its dot is on the label's own part (`findDotSpot`: rays through a 3 x 3 grid 0.5 px
  apart and 1 px around the middle all meet that part; any tooth of the row counts for the teeth).
  Otherwise the dot may move 2 or 4 px (straight or diagonal) onto its part, else it fades (the tongue
  tip from the front, the ridge behind the face). Only the ring around the dot (3.5 px, the 8 px dot)
  may meet a part that touches it or is in contact with it (`dotContacts`: the lower lip under the
  upper teeth for f v). The label that matters most for the sound (`labelPriority`) is not hidden by
  the ring alone. A shown label hides after two failed checks in a row, at once if its middle is off
  its part. Two dots nearer than 8 px: the less important one moves a little along its part.
- Label check cost (`components/mouth-3d-dots.ts`): `DotRays` projects the triangles to the screen once
  per check and keeps those near each dot (same hits as three.js's ray caster, tested). While the model
  moves: a check at most every 200 ms, only the middle of each dot (every 3rd check a full one); a
  full check once it is still for 250 ms, and at once on a new sound (not on every frame of a moving
  sound). With the CPU slowed 4x: no task over 50 ms while dragging or during a moving sound.
- Label texts: `layoutTexts` in `lib/mouth-3d.ts` (pure, tested). From the top down each text takes the
  free spot nearest to its offset: never on another text, inside the box, off every point if it can be,
  leaders not crossing nor running under another text (the texts are drawn above every leader: the
  leaders are in their own layer). If a text finds no spot, the label that matters least for the sound hides
  (`labelPriority`: the part its steps and description name most, e.g. the tongue tip for t d θ).
  The side and front offset tables blend over 16° around yaw 56, so texts slide instead of jumping.
  Checked in the browser at 360 px and 1100 px (41 sounds x 225 views each): no text on another, no
  shown dot with its middle on another part.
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
