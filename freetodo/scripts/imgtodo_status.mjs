#!/usr/bin/env node
/**
 * freetodo/scripts/imgtodo_status.mjs
 *
 * Single source of truth for per-layer status in imgtodo.md.
 * Every suburb line is rebuilt from the JPGs present in renders/<city>/:
 *
 *   - [ ] Name (`lat, lon`) — ✅ [isometric](url) · ⬜ studioghibli · ⬜ cyberpunk · ⬜ sinosphere · ⬜ rainforest
 *
 * The checkbox is [x] only when all five layers are done. A progress table is
 * written between the STATUS markers at the top of the file. Idempotent.
 *
 * Usage: bun freetodo/scripts/imgtodo_status.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STYLES = ["isometric", "studioghibli", "cyberpunk", "sinosphere", "rainforest"];
const START = "<!-- STATUS:START -->";
const END = "<!-- STATUS:END -->";

export function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

function renderIndex(rendersDir) {
  const idx = new Map(); // `${city}/${slug}` -> Map(style -> fileName)
  if (!fs.existsSync(rendersDir)) return idx;
  for (const city of fs.readdirSync(rendersDir)) {
    const dir = path.join(rendersDir, city);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^(.+)-z14-\d+-\d+-(isometric|studioghibli|cyberpunk|sinosphere|rainforest)\.jpg$/);
      if (!m) continue;
      const k = `${city}/${m[1]}`;
      if (!idx.has(k)) idx.set(k, new Map());
      idx.get(k).set(m[2], f);
    }
  }
  return idx;
}

/** Rebuild md text. baseUrl = blob URL prefix that ends where `<city>/<file>` begins. */
export function regenerate(mdText, rendersDir, baseUrl) {
  const idx = renderIndex(rendersDir);
  const lines = mdText.split(/\r?\n/);
  const totals = Object.fromEntries(STYLES.map((s) => [s, 0]));
  let suburbs = 0, complete = 0, city = null;
  const out = lines.map((line) => {
    const c = line.match(/^\s*-\s+\*\*([a-z0-9-]+)\*\*/);
    if (c) { city = c[1].toLowerCase(); return line; }
    const m = line.match(/^(\s*-\s+)\[[ x]\]\s+(.+)$/);
    if (!m || !city) return line;
    let base = m[2];
    const cut = base.search(/ \*\(| — /);
    if (cut >= 0) base = base.slice(0, cut);
    const name = base.split(" (`")[0].trim();
    const files = idx.get(`${city}/${slugify(name)}`) || new Map();
    const layers = STYLES.map((s) => {
      const f = files.get(s);
      if (!f) return `⬜ ${s}`;
      totals[s]++;
      return `✅ [${s}](${baseUrl}/${city}/${f})`;
    });
    suburbs++;
    const done = STYLES.every((s) => files.has(s));
    if (done) complete++;
    return `${m[1]}[${done ? "x" : " "}] ${base} — ${layers.join(" · ")}`;
  });

  const table = [
    START,
    `**Layer status** (✅ rendered + uploaded, ⬜ not yet) — ${complete}/${suburbs} suburbs complete`,
    "",
    "| Layer | Done | Remaining |",
    "|---|---|---|",
    ...STYLES.map((s) => `| ${s} | ${totals[s]} | ${suburbs - totals[s]} |`),
    END,
  ].join("\n");

  let text = out.join("\n");
  if (text.includes(START) && text.includes(END)) {
    text = text.replace(new RegExp(`${START}[\\s\\S]*?${END}`), table);
  } else {
    const i = text.indexOf("\n---");
    text = i >= 0 ? text.slice(0, i) + "\n\n" + table + "\n" + text.slice(i) : table + "\n\n" + text;
  }
  return { text, suburbs, complete, totals };
}

export function regenerateFile(mdPath, rendersDir, baseUrl) {
  const r = regenerate(fs.readFileSync(mdPath, "utf8"), rendersDir, baseUrl);
  fs.writeFileSync(mdPath, r.text);
  return r;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const IS = "https://github.com/ayeeff/imageschedule/blob/main/freetodo/renders";
  const FT = "https://github.com/ayeeff/freetodoimage/blob/main/renders";
  const targets = [
    ["D:/github/imageschedule/freetodo/imgtodo.md", "D:/github/imageschedule/freetodo/renders", IS],
    ["D:/github/freetodoimage/imgtodo.md", "D:/github/freetodoimage/renders", FT],
    ["D:/github/geo/site/todo/imgtodo.md", "D:/github/imageschedule/freetodo/renders", IS],
  ];
  for (const [md, renders, base] of targets) {
    if (!fs.existsSync(md)) continue;
    const r = regenerateFile(md, renders, base);
    console.log(`${md}: ${r.complete}/${r.suburbs} complete`, r.totals);
  }
}
