# UI-R6: page audit, colour themes, polish

Audit of the signed-in pages (home, practice, listening, notebook / review, progress, history list
and detail, settings, chunking guide) and the signed-out pages (welcome, login), in light and dark,
at 1280px and 360px, in English and Vietnamese, with full data, no data (empty) and slow data
(loading). Mocked API, dev server.

## Problems found and what changed

| # | Where | Problem | Fix |
|---|-------|---------|-----|
| 1 | Home, Progress, History, History detail, Notebook, Listening, Review, Settings (band goal), Practice (new sentence) | Loading was a plain "Loading..." line (or a spinner line); the page then jumped to the full layout | Skeletons in the shape of each page (`components/skeleton.tsx`) |
| 2 | App shell | Before the account loads: a blank page with "Loading..." in the corner | Shell skeleton (sidebar, top bar, page blocks) |
| 3 | Top bar | Streak chip said "No streak yet" while the streak was loading, then changed text and width | Chip-shaped skeleton until the streak is known |
| 4 | Home | "This week vs last week" appeared after the rest and pushed the cards down (layout shift) | Placeholder card while it loads |
| 5 | Home, History, Listening, Notebook | Four different empty-state styles (bolt + joke + text link; plain grey line; ...) | One `EmptyState` (icon, title, one friendly line, one action) |
| 6 | Home | Card titles were `div`s (no headings for screen readers); "Practice" / "Details" were `<a href="#">` with JS navigation | `h2` titles, real `Link`s |
| 7 | Home | "Say the word" buttons were 34x34px with only a tooltip as their name | 44px `.ds-icon-btn` with `aria-label` |
| 8 | History detail | Back arrow on its own line above the text; link 42px tall | `.ds-back`: one line, 44px |
| 9 | History | A divider under the last row; filter buttons showed "(0)" counts while loading | `.ds-rows` (no line after the last row); counts only once loaded |
| 10 | Practice, 360px (Vietnamese) | "AI sentence" chip squeezed into a three-line blob next to the topic and "Another sentence" | The row wraps; the chip never breaks |
| 11 | Practice | "Listen" was an outline button, "Listen slowly" a text button, side by side | Both outline (both play audio) |
| 12 | Settings, 360px | Long e-mail broke mid-word ("...example.co" / "m") | Wraps after the "@" |
| 13 | Settings | Measured band value not lined up with the target select and Save button | Value box has the control height |
| 14 | All cards | Card padding was 20, 22, 24 or 26px depending on the page; 24px on phones left little room | `--ds-card-pad` (22px, 18px on phones), `--ds-page-gap` |
| 15 | Global | The theme colour fade ran even with reduced motion (its selector beat the global reduced-motion rule) | Fade only under `prefers-reduced-motion: no-preference` |

## New

- Colour themes: Wizard purple (default), Ocean, Forest, Sunset, in light and dark; and High
  contrast. Settings > Theme. Applied before the first paint. See `docs/design-system.md`.
- `npm run check-ui` checks every colour pair in 16 themes (4 palettes x normal / high contrast x
  light / dark) and that dark blocks override every token of their light block.

## Not changed (known)

- Pronunciation-tip rows (History detail, Practice result) are 26px tall: `components/word-tips.tsx`
  belongs to the mouth-shape track.
- Practice tabs scroll sideways at 360px ("IELTS Part 3" is off-screen) with no fade hint.
- Daily goal and Sample voice cards keep an empty line under them on purpose: the "Saved" message
  appears there without moving the page.
- The Vietnamese practice title is "Luyện nói · Practice" (two languages): a wording choice, not changed.
- Mock test, games and sound pairs were not audited (other tracks).
