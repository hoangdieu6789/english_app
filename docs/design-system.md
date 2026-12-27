# Boltwise design system

Boltwise ("Listen sharp, speak bright." / "Nghe tinh ý, nói tự tin."; formerly Boltspeak) follows the David Studio look (`david_studio/docs/design-system.md`,
`david_studio/docs/rules/ui-rules.md`): **easy to read first, fun second**, Dracula / Alucard colors,
Hogwarts humor, toy-like 3D. Its own motif is the **lightning bolt**.

Tokens: `frontend/app/globals.css` (light = `:root`, dark = `.dark` on `<html>`).
Checks: `npm run check-ui` (contrast in both themes, no raw colors, no px font sizes) and
`npm run test:theme` (theme rules).

## Theme

| Mode | Behaviour |
|------|-----------|
| System (default) | follows the OS, live |
| Light / Dark | Alucard / Dracula |
| Sun | light from sunrise to sunset at the learner's place (location asked only for this mode, rounded to 0.1°, kept on the device); no location: 06:00–18:00 |

- Saved per device: `localStorage["speakup.theme"]`, `localStorage["speakup.geo"]`,
  `localStorage["speakup.palette"]`, `localStorage["speakup.contrast"]`.
- `lib/theme/boot.ts` runs as an inline `<head>` script before the first paint (no flash) and holds
  the rules (`sunTimes`, NOAA formula; `isDark`). `lib/theme/index.tsx` keeps `<html>` in sync with
  the OS and the clock (every minute). Switch: `components/theme-switcher.tsx` (sidebar, Progress).

### Colour themes (accent palettes) and high contrast

Settings > Theme also has **Colour** and **High contrast** (`components/accent-picker.tsx`).

| Palette | Light `--ds-primary` | Dark `--ds-primary` |
|---------|----------------------|---------------------|
| Wizard purple (default) | `#644AC9` | `#BD93F9` |
| Ocean | `#0A6385` | `#7CC8F8` |
| Forest | `#1D6A4F` | `#6FDCAE` |
| Sunset | `#AD3550` | `#FF9FB4` |

- A palette changes the accent only: `--ds-primary` (+ `-hover`, `-active`, `-edge`, `-contrast`),
  the light hero wash (`--ds-hero-bg`) and the sign-in glow. Surfaces, text, status and criterion
  colors never change, so scores read the same in every palette.
- CSS: `[data-palette="ocean"] { ... }` (light) and `.dark [data-palette="ocean"], .dark[data-palette="ocean"]`
  (dark) in `globals.css`. The selector works on any element, so a swatch with `data-palette="forest"`
  shows Forest in the current mode. A dark block must set every token its light block sets
  (`check-ui` fails otherwise).
- High contrast: `:root[data-contrast="high"]` and `:root.dark[data-contrast="high"]`. Darker text,
  stronger borders and card edges, plainer surfaces, a 4px focus ring and underlined links in the
  page content. It never touches the accent, so it combines with every palette. With no saved choice
  it follows the OS (`prefers-contrast: more`); the switch saves `high` or `normal`.
- `lib/theme/boot.ts` (`readPalette`, `isHighContrast`, `paintAccent`) sets `data-palette` and
  `data-contrast` on `<html>` in the same inline script as the dark class: no flash.
- Add a palette: add it to `PALETTES` in `boot.ts`, the two CSS blocks, `settings.palette.<name>` in
  both languages. `npm run check-ui` then checks every text pair for 4 palettes x normal / high
  contrast x light / dark (16 themes).

## Colors

| Token | Light | Dark | Use |
|-------|-------|------|-----|
| `--ds-surface-subtle` | `#FFFBEB` | `#282A36` | page |
| `--ds-surface` | `#FFFDF4` | `#21222C` | cards, sidebar, header |
| `--ds-text` / `-secondary` / `-muted` | `#3A3846` / `#504C63` / `#5C5870` | `#E2E2EA` / `#C3C8E0` / `#AAB1D3` | text |
| `--ds-primary` | `#644AC9` | `#BD93F9` | buttons, links, active nav |
| `--ds-bolt` / `--ds-bolt-fill` | `#7A6510` / `#F2C94C` | `#F1FA8C` | bolt text / bolt shape, focus ring |
| `--ds-success` / `warning` / `danger` | `#14710A` / `#9A4510` / `#B42318` | `#50FA7B` / `#FFB86C` / `#FF7A7A` | scores (always with a number) |
| `--ds-hero-bg` | purple night sky | darker purple | dashboard hero, sign-in panel |

Each IELTS criterion has its own bar color (`--ds-crit-fc`, `--ds-crit-lr`, `--ds-crit-gra`,
`--ds-crit-pron`); the label is the criterion name only (no Hogwarts house names).

### Using purple

Purple is the accent only: primary buttons, links, the active nav icon, the focus of a choice.
Big surfaces never use it: hero panels are a light parchment wash (light) or charcoal (dark),
selected items use a warm neutral background, and grey text is a warm neutral (no purple cast).
`npm run check-ui` checks text on both ends of the hero gradient.

## Type

| Use | Font | Token sizes |
|-----|------|-------------|
| Body | Nunito 450 (`--font-sans`) | reading text `--text-base` 18px, labels `--text-sm` 16px, minimum `--text-xs` 14px |
| Headings | Baloo 2 (`--font-display`; Fredoka, used by the hub, has no Vietnamese letters) | `--text-lg` … `--text-4xl` |
| Logo word only (name in `frontend/lib/brand.ts`) | Almendra Bold (`--font-logo`) | |

Fonts come from `next/font/google` (self-hosted at build). Never write a px font size in a
component: use `var(--text-*)`.

## Spacing

4px steps: `--ds-space-1` 4, `-2` 8, `-3` 12, `-4` 16, `-5` 20, `-6` 24, `-8` 32.
Cards use `--ds-card-pad` (22px, 18px on phones); compact cards (stat tiles, a video frame,
a one-line notice, a list wrapper) use `--ds-card-pad-sm` (14px / 12px) and the one big focus card
on a page (the Notebook flashcard, the welcome card) `--ds-card-pad-lg` (32px / 24px). Never a px
padding on a `.ds-card` (inline, or in a class used with it): `npm run check-ui` fails on one. Cards on a page are `--ds-page-gap` apart (20px, 14px on phones). `.ds-section` = a card body with that padding and a 12px gap;
`.ds-section-title` (h2, display font, `--text-base`) and `.ds-section-head` (title + a link on the
right, 44px tall) are the one card-heading style. `.ds-sub-title` labels a group inside a card,
`.ds-hint` is the small muted line under a control. `.ds-rows` splits list rows with a thin line
(none after the last row).

## Loading and empty states

- **Loading = skeletons, not spinners or "Loading..." lines** (`components/skeleton.tsx`): `Skeleton`,
  `SkeletonCard`, `SkeletonRows`, inside `Loading` (role=status, one "Loading" for screen readers).
  Draw the page's real blocks (hero, stat tiles, cards) so nothing jumps when data arrives. They fade
  in after 150ms (fast loads show nothing) and pulse with opacity only; reduced motion: still.
  The app shell has its own skeleton (sidebar, top bar), and the streak chip is a skeleton until the
  streak is known (no "No streak yet" flash). A spinner is only for a button that is working
  ("Scoring...").
- **Empty states** (`components/empty-state.tsx`): an icon (the bolt by default, or an `IconTile`),
  a short title, one friendly line that says what will fill this place, and at most one action
  (an outline button when the page already has a primary button). A joke may sit in `eyebrow`.
- **Error states** (`components/error-state.tsx`): when a page's data request fails, show
  `ErrorState` (danger icon tile, a short title, one plain line, a "Try again" outline button that
  calls `refetch`) instead of a red text line. The text is `role="alert"`; the button keeps focus
  and shows a spinner while it retries. Never show raw backend messages. Keep what still works
  visible (Home keeps the hero and "Start speaking" when the summary fails). Data from an earlier
  success wins over a failed refetch. Queries retry once, never on a 4xx other than 408/429
  (`lib/react-query-provider.tsx`). Decide with `queryView(q)` (`lib/query-state.ts`): `failed`
  stays true while "Try again" runs (React Query v5 puts a never-loaded query back to `pending`,
  so `isError` would unmount the error state and drop focus); `loading` is for the skeleton.
  After a successful retry focus moves to the new content's container. A 4xx on a detail page
  (deleted or bad id) is "not found" with no retry button.
- Small icon buttons inside cards: `.ds-icon-btn` (44px). "Back to ..." links: `.ds-back` (icon and
  text on one line, 44px tall) on every page (lesson, attempt, game, password pages); never an
  icon-only back button.
- **Headings**: one visible `h1` per page (the shell title, or the page's own on welcome / 404,
  which also have a `<main>`), card titles are `h2` (`.ds-section-title`), groups inside a card `h3`.
  A card without a visible title gets a `.ds-sr-only` `h2` (Practice sentence, the lesson list).
- **Confirm a destructive action** (delete a lesson): ask inside the card, never `window.confirm`
  / `alert`. The question, Cancel (outline) and the action (`.ds-btn-danger`); the focus moves to
  Cancel; Cancel or Escape closes it and puts the focus back on the button that opened it; while it
  works the buttons are `aria-disabled` (a disabled button drops the focus); a failure shows one
  plain `role="alert"` line in the same place. Only one question open at a time. After it works the
  item leaves the cached list at once (a failing refetch can't leave it stuck), the focus moves to
  the list (a named `role="region"`) and a polite `role="status"` line says what was deleted.
- **Form errors** (sign in / sign up): the error line is always in the DOM with two lines of room
  (`AuthError`, `role="alert"`; every message fits two lines at 360px), so the button never jumps;
  the fields it is about get `aria-invalid` + `aria-describedby`; typing clears it.
- **Tabs** (`role="tab"` rows: Practice, Listening library and lesson, Notebook, Sound pairs, mouth
  picture type): always through `useTabs` (`lib/use-tabs.ts`; key maths in `lib/tab-keys.ts`,
  `npm run test:tabs`). One Tab stop (the selected tab), Left / Right wrap, Home / End, each tab has
  `aria-controls` on one `role="tabpanel"` that is `aria-labelledby` the selected tab, and the
  tablist has an `aria-label`. Activation: **automatic** (the arrows select) when switching only
  swaps a view (Listening sources, Notebook, 2D / 3D); **manual** (the arrows move the focus,
  Enter / Space selects) when switching loads code or ends a run: Practice Part tabs (lazy IELTS
  chunk, prefetched on hover / focus, and a new question set), lesson Dictation, Sound pairs drills.
  The look stays with the page (`.ls-seg` or the `.ds-tabs` pill row). A choice that is a setting,
  not a view, is `RadioButtons` (radiogroup).
- **Pop-ups from a button** (account menu, phone "More"): a disclosure, not `role="menu"`: the
  button has `aria-expanded` + `aria-controls`, the list comes right after it in the DOM, Tab moves
  through the items, Tab out of it / a click outside / Escape closes it, and Escape puts the focus
  back on the button.
- Status chips and badges with a short visible value (the streak "6", the Notebook badge "3") give
  screen readers the full sentence as `.ds-sr-only` text ("6-day streak", "3 cards due") and hide
  the bare value; never `aria-label` on a plain `span`.

## Shape and motion

- Cards: 16px radius, thick bottom edge `--ds-depth` (6px), crisp in light mode.
- Buttons: 48px tall (44px small), edge `--ds-primary-edge`, press down on click.
- Phones (< 900px): bottom tab bar, account menu in the top bar, grids become one column.
  The tab bar holds at most five pages plus "More" (`phone: false` in `NAV_ITEMS`, `lib/nav.ts`;
  `components/app-shell.tsx`): six columns keep every label readable at 320px in English and Vietnamese.
  A tab label is the page's one name (`nav.<page>`, below); a two-word name wraps onto two lines at
  the space, and no word is wider than a 320px tab (`TAB_WORD_MAX_PX`, measured Nunito widths in
  `npm run test:nav`), so they also fit at 360px with a 112.5% root font. The rest sit in the "More"
  list (a disclosure, phones only).
- Logo and tab icon: the David Studio bolt (the same `favicon.ico`, `icon.svg`, `apple-icon.png`,
  `icon-192/512.png` as the hub and vim-practice; copy them from `david_studio/apps/hub`, never
  redraw). `BoltMark` in `components/brand.tsx` draws the same mark from `--ds-logo-*` tokens, the
  same in light and dark. It is the only filled mark in the UI.
- Icons: Lucide line icons only, through `components/icon.tsx` (`<Icon name=... />`, one meaning =
  one icon, sizes sm 16 / md 20 / lg 24; `IconTile` for stat icons). `npm run check-ui` fails on
  icon fonts or direct `lucide-react` imports.
- Bolt motif elsewhere: streak icon (flickers once), recording glow, daily goal ring, empty states.
  Not on nav items or buttons.

## 3D depth

Toy depth (Duolingo) with a little parallax (Apple), on the home page only. Readable first: only
decoration moves; text never rotates, scales or blurs. Maths: `lib/depth.ts` (`npm run test:depth`).
Tokens: `--ds-lift`, `--ds-press`, `--ds-tilt-glare`, `--ds-lift-shadow`, `--ds-ring-*`, `--ds-scene-*`
in `globals.css` (mixed from `--ds-primary` / `--ds-bolt-fill`, so every palette works).

| Piece | Component | What it does |
|-------|-----------|--------------|
| Tilt card | `components/tilt-card.tsx` (`TiltCard`, or `useTilt` + `TiltPlate`) | Follows the mouse with a soft accent highlight under the pointer; less tilt on big cards (an edge never moves more than 14px). **Link card** (`href`): at most 6°, lifts 2px with a deeper edge on hover and keyboard focus, presses down 3px on click (touch: 2px, no tilt). **Section card** (not a link: week, weak words, trend): at most 3°, highlight only: no lift, no deeper edge, no focus or high-contrast outline, so it never looks like a button (its own links show their focus ring). |
| Hero scene | `components/parallax-hero.tsx` (`ParallaxHero`) | Three layers behind the greeting: far glow, voice-wave hills, sparks. Front layers move more (max 14px). Follows the mouse, and the phone's tilt on touch screens, only while the panel is on screen. Never asks for permission: iOS/iPadOS only sends tilt after `DeviceOrientationEvent.requestPermission()` (a prompt), so it is skipped there (detected by user agent; Chromium also has `requestPermission` but does not need it, so that is not a test). The way the phone is held when the panel comes on screen (or the screen turns) reads as centre; landscape swaps the axes (`screen.orientation.angle`). The sparks left of the ring are hidden on phones (they would sit on the text); the sparks next to the ring live with the ring (`.g3d-orbit`, ring units, 0.6 deep), so they never slip behind it. |
| 3D goal ring | `components/goal-ring-3d.tsx` (`GoalRing3D`) | Today's goal as a thick ring (6 stacked SVG copies, CSS 3D, no WebGL) on a coin, in a resting pose. Fills to today's progress on load, turns with the hero parallax (max 12°), spins once when the goal is reached (once a day per learner on this device, `localStorage["speakup.goalSpin.<user id>"]`, or when it is reached while the page is open; blocked storage: it spins, nothing is saved). The count is a flat layer above it that follows the coin's centre on screen (`coinShift`), so it stays centred while the ring turns. |
| Extruded numbers | `.ds-num-3d`, `.ds-tile-3d` | Two stacked 1px solid shadows in the tile's tone (`--tone`, else the text colour); stat icons get a 3px edge. No blur. |

How the card works: the card keeps its box (no layout change when you swap a `.ds-card` for a
`TiltCard`); its surface, border and edge move to `.tilt-plate`, which is the only thing that rotates.
`will-change` is on only while the mouse is over it. **The card's own box never moves**: lift and
press use `translate` on its children (the plate and the content), never `transform` on the card.
If the card itself moved, a press at its top edge would start on the link and end outside it (no
click), and a pointer on its bottom edge would fall off the lifted card, drop it, and lift it again
(flicker).

Rules:

- Transforms and opacity only; never animate size, position in the flow, or anything that moves
  other elements. CLS stays 0.
- Pointer listeners are passive, one `requestAnimationFrame` per frame at most, removed on unmount.
  Measured (production build, 1280px, mouse moving): script about 0.15ms and style + layout + paint
  about 0.5ms per frame (95th percentile 1ms); no long tasks.
- Scene layers sit under hero text: `npm run check-ui` stacks every scene layer on both ends of the
  hero gradient and checks the hero text on it (4.5:1, 16 themes). Keep scene tints low.
- **Reduced motion**: no tilt, no parallax, no fill animation, no spin. Static depth stays (edges,
  the ring's resting pose, extruded numbers).
- **High contrast**: flat. No tilt, lift, highlight, scene or ring thickness; a hovered or focused
  link card gets a 2px strong outline (section cards do not); numbers lose their shadows; stat icons
  get a 2px outline.
- Not on buttons, nav or reading text. One focal object per screen (the ring).

## Layout

- Sidebar (wide screens): logo + slogan, Home, then the pages in four groups by what the learner
  does (`NAV_GROUPS` in `lib/nav.ts`): Speaking (Practice, Mock test), Pronunciation (Mouth shapes,
  Sound pairs), Listening and vocabulary (Listen, My words, Games), Your progress (Stats, History);
  an account card at the bottom (email on one line, band) opens a small list (a disclosure):
  Settings, Sign out. A group is `role="group"` named by its visible label (`aria-labelledby`), not a
  heading (the sidebar comes before the page's `h1`). 44px rows and tight group labels: the whole
  sidebar is 763px tall, so it fits a 768px-tall window with no scroll (shorter windows scroll it).
- **One name per page**: `nav.<page>` is the sidebar label, the page title, the phone tab, the More
  item, and the name every link, Home card and back link uses ("Back to History" =
  `nav.backTo` + `nav.history`). Never a second name (no separate title or short label); a tab
  inside a page never repeats the page's name ("Due today / All words" on My words).
  `npm run test:nav` fails on a `nav.title.*` / `nav.short.*` key or two pages with one name.
- Active nav item: light purple background, purple icon and text, bold. No extra marker.
- Top bar: one line, the page title on the left; streak chip and a light/dark toggle on the right
  (plus the account button on phones). The page subtitle is the first line of the content.
  Wide screens (>= 900px): the top bar and the content share ONE centred frame (`--app-frame`,
  1120px, the widest page) and a narrower page sits at the frame's left edge, so the title, the
  subtitle and the content start at the same x on every page and the title never moves.
  Phones and tablets: the top bar and the page are centred at the page's width.
- `AppShell width={n}`: the page's content width (`--app-page`). A page wrapper may repeat it as
  `maxWidth` but must not centre itself (no `margin: 0 auto`).
- Settings page (`/settings`): theme (system / light / dark / sun, colour, high contrast), language,
  daily goal, sample voice, band goal, account.
- Home: a full-width greeting panel (text and button left, daily ring right; on phones the small
  ring sits next to the title), a row of three stat tiles, then two cards.
- Stat tiles (Home `.dash-stats`, Progress `.ds-stat-grid`): two per row on phones from 360px (an
  odd last tile takes the whole row; at <= 640px the narrow Home tiles put the icon above the text).
- Listening library on phones (<= 640px): when the learner has lessons, the "New listening lesson"
  form folds behind a full-width button (a disclosure: `aria-expanded` + `aria-controls`) and the
  lessons come right after it; with no lessons the form is open as on wide screens. While the list
  loads on a phone only skeletons show (no form that folds away a moment later). There is one form
  instance (only hidden), so a half-typed topic survives a resize; when the first lesson folds the
  form away, the focus moves to the new lesson card.
- One looping animation per screen; `prefers-reduced-motion` stops everything.
- Practice on phones (<= 640px): the shadowing record button sits in a sticky bar right above the
  tab bar (`.pr-recbar`), so it is on the first screen. Sticky, not fixed: the same button in the
  same DOM place, so focus order and content stay as they are.
- Jokes (Platform 9¾, "Mischief managed", spells) only in taglines and empty states, never in buttons,
  always through i18n keys.
