#!/usr/bin/env node
// UI checks (docs/design-system.md): text contrast >= 4.5:1 in light and dark, no raw colors
// and no raw px font sizes in app/ and components/. Run: node scripts/check-ui.mjs
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const css = readFileSync(join(root, "app/globals.css"), "utf8");

function block(selector) {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const end = css.indexOf("\n}", start);
  const vars = {};
  for (const m of css.slice(start, end).matchAll(/(--[\w-]+):\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
  return vars;
}
const light = block(":root");
const dark = { ...light, ...block(".dark") };

// Every accent palette x normal / high contrast x light / dark (lib/theme/boot.ts PALETTES).
const bootSrc = readFileSync(join(root, "lib/theme/boot.ts"), "utf8");
const PALETTES = JSON.parse((bootSrc.match(/PALETTES: Palette\[\] = (\[[^\]]*\])/) || [])[1] || "[]");
if (PALETTES[0] !== "purple" || PALETTES.length < 2) throw new Error("could not read PALETTES from lib/theme/boot.ts");
const hcLight = block(':root[data-contrast="high"]');
const hcDark = block(':root.dark[data-contrast="high"]');
const THEMES = [];
const LEAKS = [];
// A dark block must set every token its light block sets, or the light value leaks into dark.
for (const k of Object.keys(hcLight)) if (!(k in hcDark)) LEAKS.push(`high contrast: ${k} is set for light but not for dark`);
for (const p of PALETTES) {
  const pl = p === "purple" ? {} : block(`[data-palette="${p}"]`);
  const pd = p === "purple" ? {} : block(`.dark[data-palette="${p}"]`);
  for (const k of Object.keys(pl)) if (!(k in pd)) LEAKS.push(`palette ${p}: ${k} is set for light but not for dark`);
  for (const hc of [false, true]) {
    const tag = `${p}${hc ? "+high-contrast" : ""}`;
    THEMES.push([`light ${tag}`, { ...light, ...pl, ...(hc ? hcLight : {}) }]);
    THEMES.push([`dark ${tag}`, { ...dark, ...pl, ...(hc ? hcLight : {}), ...pd, ...(hc ? hcDark : {}) }]);
  }
}

function hex(theme, name) {
  let v = theme[name];
  for (let i = 0; v && v.startsWith("var(") && i < 5; i++) v = theme[v.slice(4, -1)];
  if (!v || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${name} is not a hex color: ${v}`);
  return v;
}
function lum(h) {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// [text, background, minimum]: every text color on every surface it is used on.
const SURFACES = ["--ds-surface", "--ds-surface-subtle", "--ds-surface-muted"];
const TEXTS = ["--ds-text", "--ds-text-secondary", "--ds-text-muted", "--ds-primary", "--ds-success", "--ds-warning", "--ds-danger", "--ds-info", "--ds-bolt", "--ds-crit-fc", "--ds-crit-lr", "--ds-crit-gra", "--ds-crit-pron"];
const PAIRS = [];
for (const t of TEXTS) for (const s of SURFACES) PAIRS.push([t, s, 4.5]);
PAIRS.push(
  ["--ds-primary", "--ds-primary-50", 4.5], // active nav item
  ["--ds-text", "--ds-primary-50", 4.5], // streak chip
  ["--ds-text", "--ds-pw-flash", 4.5], // password text during the reveal flash
  ["--ds-primary-contrast", "--ds-primary", 4.5], // button text
  ["--ds-primary-contrast", "--ds-primary-hover", 4.5], // button text on hover
  ["--ds-primary", "--ds-primary-100", 4.5], // avatar initials
  ["--ds-success", "--ds-success-bg", 4.5],
  ["--ds-warning", "--ds-warning-bg", 4.5],
  ["--ds-danger", "--ds-danger-bg", 4.5],
  ["--ds-info", "--ds-info-bg", 4.5],
  ["--ds-logo-bolt-from", "--ds-logo-tile", 3], // logo bolt (graphic, 3:1)
  ["--ds-logo-bolt-to", "--ds-logo-tile", 3],
  ["--ds-focus", "--ds-surface", 3], // focus ring (non-text, 3:1)
  ["--ds-border-strong", "--ds-surface", 1.5],
  ["--ds-bolt", "--ds-primary-50", 3], // streak icon on the streak chip (graphic, 3:1)
  // Game world (same in both themes): ink on parchment, light text on the night sky.
  ["--ds-game-ink", "--ds-game-parchment", 4.5],
  ["--ds-game-ink", "--ds-game-parchment-2", 4.5],
  ["--ds-game-ink-muted", "--ds-game-parchment", 4.5],
  ["--ds-game-good-ink", "--ds-game-parchment", 4.5],
  ["--ds-game-bad-ink", "--ds-game-parchment", 4.5],
  ["--ds-game-on-night", "--ds-game-night-1", 4.5],
  ["--ds-game-on-night", "--ds-game-night-2", 4.5],
  ["--ds-game-on-night", "--ds-game-night-3", 4.5],
  ["--ds-game-on-night-muted", "--ds-game-night-1", 4.5],
  ["--ds-game-on-night-muted", "--ds-game-night-2", 4.5],
  ["--ds-game-gold", "--ds-game-night-2", 4.5],
  ["--ds-game-ink", "--ds-game-gold", 4.5],
);

let failed = LEAKS.length;
for (const l of LEAKS) console.log(`FAIL ${l}`);
// Hero panels: text on both ends of the --ds-hero-bg gradient.
for (const [name, theme] of THEMES) {
  const stops = (theme["--ds-hero-bg"] || "").match(/#[0-9a-f]{6}/gi) || [];
  if (stops.length < 2) {
    failed++;
    console.log(`FAIL ${name}: --ds-hero-bg needs two hex stops`);
  }
  for (const stop of stops) {
    for (const [fg, min] of [["--ds-hero-text", 4.5], ["--ds-hero-text-muted", 4.5], ["--ds-primary", 3]]) {
      const r = ratio(hex(theme, fg), stop);
      if (r < min) {
        failed++;
        console.log(`FAIL contrast ${name}: ${fg} on hero ${stop} = ${r.toFixed(2)} (min ${min})`);
      }
    }
  }
}
// Hero scene (components/parallax-hero.tsx): its layers are see-through tints of an accent
// colour, mixed with color-mix(in srgb, var(--x) N%, transparent). Text must stay readable on the
// worst spot: every layer stacked on either end of the hero gradient.
function rgb(h) {
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function toHex(c) {
  return "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}
function tint(theme, name) {
  const m = (theme[name] || "").match(/^color-mix\(in srgb, var\((--[\w-]+)\) (\d+(?:\.\d+)?)%, transparent\)$/);
  if (!m) throw new Error(`${name} must be color-mix(in srgb, var(--token) N%, transparent): ${theme[name]}`);
  return [rgb(hex(theme, m[1])), Number(m[2]) / 100];
}
const SCENE = ["--ds-scene-glow-a", "--ds-scene-glow-b", "--ds-scene-wave-a", "--ds-scene-wave-b"];
for (const [name, theme] of THEMES) {
  const layers = SCENE.map((n) => tint(theme, n));
  for (const stop of (theme["--ds-hero-bg"] || "").match(/#[0-9a-f]{6}/gi) || []) {
    const bg = layers.reduce((c, [col, a]) => c.map((v, i) => v * (1 - a) + col[i] * a), rgb(stop));
    for (const fg of ["--ds-hero-text", "--ds-hero-text-muted"]) {
      const r = ratio(hex(theme, fg), toHex(bg));
      if (r < 4.5) {
        failed++;
        console.log(`FAIL contrast ${name}: ${fg} on hero scene over ${stop} = ${r.toFixed(2)} (min 4.5)`);
      }
    }
  }
}
for (const [name, theme] of THEMES) {
  for (const [fg, bg, min] of PAIRS) {
    const r = ratio(hex(theme, fg), hex(theme, bg));
    if (r < min) {
      failed++;
      console.log(`FAIL contrast ${name}: ${fg} on ${bg} = ${r.toFixed(2)} (min ${min})`);
    }
  }
}

// Source rules
// (card padding, see cardPadding below)
const PX_PAD = /padding(?:-inline|-block|-top|-right|-bottom|-left|Inline|Block|Top|Right|Bottom|Left)?:\s*(?:"([^"]*)"|`([^`]*)`|(\d+(?:\.\d+)?)\b)/g;
const pxIn = (v) => /(^|[\s(,])(?!0(?:px)?\b)\d+(?:\.\d+)?px\b/.test(v);
const cardClasses = new Set();
function* files(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (p.endsWith(".tsx")) yield p;
  }
}
const ALLOW_PX_FONT = new Set(["components/brand.tsx"]); // logo size is computed
for (const dir of ["app", "components"]) {
  for (const p of files(join(root, dir))) {
    const rel = relative(root, p);
    readFileSync(p, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(line) && !line.trim().startsWith("//")) {
          failed++;
          console.log(`FAIL raw color ${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
        }
        // Icons: one set, one registry (components/icon.tsx).
        if (/\bpi pi-|<i className=/.test(line)) {
          failed++;
          console.log(`FAIL icon font ${rel}:${i + 1}: use <Icon name=... /> from components/icon.tsx`);
        }
        if (/from "lucide-react"/.test(line) && rel !== "components/icon.tsx") {
          failed++;
          console.log(`FAIL direct lucide import ${rel}:${i + 1}: add the icon to ICONS in components/icon.tsx`);
        }
        const px = line.match(/fontSize: (\d+(?:\.\d+)?)\b|font: ["`]\d{3} (\d+(?:\.\d+)?)px/);
        if (px && !ALLOW_PX_FONT.has(rel)) {
          const v = Number(px[1] ?? px[2]);
          // icon glyph sizes (<i> elements) may use px; text must use --text-* tokens
          if (!line.includes("<i ")) {
            failed++;
            console.log(`FAIL px font size ${rel}:${i + 1}: ${v}px, use var(--text-*)`);
          }
        }
      });
    cardPadding(rel, readFileSync(p, "utf8"));
  }
}

// Cards: padding comes from --ds-card-pad / -sm / -lg (docs/design-system.md), never a px value,
// neither inline on a .ds-card element nor in a class used together with ds-card.
function openingTags(src) {
  // Every JSX opening tag, as text (braces and quotes skipped, so `=>` inside props is fine).
  const out = [];
  const re = /<([A-Za-z][\w.]*)\b/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 0;
    let quote = "";
    let j = m.index + m[0].length;
    for (; j < src.length; j++) {
      const c = src[j];
      if (quote) {
        if (c === quote && src[j - 1] !== "\\") quote = "";
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    out.push({ text: src.slice(m.index, j), at: m.index });
  }
  return out;
}
function cardPadding(rel, src) {
  for (const tag of openingTags(src)) {
    const cls = tag.text.match(/className=(?:"([^"]*)"|\{`([^`]*)`\})/);
    const names = (cls?.[1] ?? cls?.[2] ?? "").split(/\s+/);
    if (!names.includes("ds-card")) continue;
    for (const n of names) if (/^[\w-]+$/.test(n) && n !== "ds-card") cardClasses.add(n);
    const style = tag.text.match(/style=\{\{([\s\S]*)\}\}/)?.[1] ?? "";
    for (const pm of style.matchAll(PX_PAD)) {
      const v = pm[1] ?? pm[2] ?? pm[3];
      if (pm[3] !== undefined ? Number(v) !== 0 : pxIn(v)) {
        failed++;
        const line = src.slice(0, tag.at).split("\n").length;
        console.log(`FAIL px card padding ${rel}:${line}: padding ${v}, use var(--ds-card-pad[-sm|-lg])`);
      }
    }
  }
}
// Classes that share an element with ds-card: their padding in globals.css must use the tokens.
for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const selectors = rule[1].split(",").map((s) => s.trim());
  const hit = selectors.find((s) => [...cardClasses].some((c) => new RegExp(`\\.${c}(?![\\w-])[^\\s>+~]*$`).test(s)) || /\.ds-card(?![\w-])[^\s>+~]*$/.test(s));
  if (!hit || hit.startsWith("@")) continue;
  for (const d of rule[2].matchAll(/padding(?:-inline|-block|-top|-right|-bottom|-left)?:\s*([^;]+)/g)) {
    if (pxIn(d[1])) {
      failed++;
      console.log(`FAIL px card padding globals.css "${hit}": padding ${d[1].trim()}, use var(--ds-card-pad[-sm|-lg])`);
    }
  }
}

const reduced = /@media \(prefers-reduced-motion: reduce\)/.test(css);
if (!reduced) {
  failed++;
  console.log("FAIL no prefers-reduced-motion rule in globals.css");
}

console.log(failed ? `\n${failed} problem(s)` : `check-ui: OK (${PAIRS.length} color pairs x ${THEMES.length} themes and the hero scene, no raw colors, px fonts, px card padding or stray icons)`);
process.exit(failed ? 1 : 0);
