// First-load JS budget per route (round H1, docs/optimize-plan.md). Run after `next build`:
//   npm run size:check            fails when a route's first-load JS (gzip) is over its budget,
//                                 or when three.js shows up in the server build
//   npm run size:check -- --update   writes scripts/size-budget.json from this build (+5%)
//
// First-load JS of a route = the root main files of .next/build-manifest.json plus every
// entryJSFiles list of the route's page_client-reference-manifest.js (layout + page; the
// not-found and global-error entries are left out), each file gzip -9, deduped. The noModule
// polyfill chunk is not counted (modern browsers skip it), nor are lazy chunks (import()).
// The numbers are Turbopack's (`next build` default here).
import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const HEADROOM = 1.05;
const BUDGET_FILE = new URL("./size-budget.json", import.meta.url);

function walk(dir, name, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, name, out);
    else if (e.name === name) out.push(p);
  }
  return out;
}

/** First-load JS per route: [{ route, gzKB }], biggest first. */
export function measure(nextDir) {
  const bm = JSON.parse(readFileSync(join(nextDir, "build-manifest.json"), "utf8"));
  const root = bm.rootMainFiles.map((f) => f.replace(/^static\//, ""));
  const sizes = new Map();
  const gz = (f) => {
    if (!sizes.has(f)) sizes.set(f, gzipSync(readFileSync(join(nextDir, "static", f)), { level: 9 }).length);
    return sizes.get(f);
  };
  const require = createRequire(import.meta.url);
  globalThis.__RSC_MANIFEST = {};
  for (const f of walk(join(nextDir, "server/app"), "page_client-reference-manifest.js")) require(resolve(f));
  const out = [];
  for (const [route, m] of Object.entries(globalThis.__RSC_MANIFEST)) {
    const files = new Set(root);
    for (const [entry, list] of Object.entries(m.entryJSFiles ?? {})) {
      if (entry.includes("not-found") || entry.includes("global-error")) continue;
      for (const c of list) files.add(c.replace(/^static\//, ""));
    }
    let bytes = 0;
    for (const f of files) bytes += gz(f);
    out.push({ route: route.replace(/\/page$/, "") || "/", gzKB: Math.round((bytes / 1024) * 10) / 10 });
  }
  return out.sort((a, b) => b.gzKB - a.gzKB);
}

/** Routes over budget. A route with no budget of its own uses budgets["*"]. */
export function overBudget(results, budgets) {
  return results
    .map((r) => ({ ...r, budget: budgets[r.route] ?? budgets["*"] }))
    .filter((r) => r.budget === undefined || r.gzKB > r.budget);
}

/** Budgets from a build: each route's size + 5% (rounded up to 1 KB); "*" = the biggest. */
export function budgetsFrom(results) {
  const b = {};
  for (const r of results) b[r.route] = Math.ceil(r.gzKB * HEADROOM);
  b["*"] = Math.max(...Object.values(b));
  return b;
}

/** Server chunks that contain three.js (it must stay browser-only: components/mouth-diagram.tsx). */
export function threeInServer(nextDir) {
  return findJs(join(nextDir, "server")).filter((f) => readFileSync(f, "utf8").includes("WebGLRenderer"));
}

function findJs(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) findJs(p, out);
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

function main() {
  const nextDir = resolve(process.argv.find((a) => a.startsWith("--next="))?.slice(7) ?? ".next");
  if (!existsSync(join(nextDir, "build-manifest.json"))) {
    console.error(`size:check: no build in ${nextDir}; run \`npx next build\` first`);
    process.exit(2);
  }
  const results = measure(nextDir);
  if (process.argv.includes("--update")) {
    writeFileSync(BUDGET_FILE, JSON.stringify(budgetsFrom(results), null, 2) + "\n");
    console.log(`size:check: wrote ${BUDGET_FILE.pathname} from ${results.length} routes`);
    return;
  }
  const budgets = JSON.parse(readFileSync(BUDGET_FILE, "utf8"));
  for (const r of results) console.log(`${String(r.gzKB).padStart(7)} KB  (budget ${budgets[r.route] ?? budgets["*"]})  ${r.route}`);
  const over = overBudget(results, budgets);
  const three = threeInServer(nextDir);
  for (const r of over) console.error(`size:check: ${r.route} first-load JS ${r.gzKB} KB gzip is over its budget of ${r.budget} KB`);
  for (const f of three) console.error(`size:check: three.js is in the server build: ${f}`);
  if (over.length || three.length) {
    console.error("A real size increase: make the new code lazy (import()), or raise the budget on purpose with `npm run size:check -- --update`.");
    process.exit(1);
  }
  console.log(`size:check: OK (${results.length} routes within budget, no three.js in the server build)`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
