/**
 * scripts/generate_ghibli_wave.mjs
 *
 * Scheduled GitHub Actions artwork generator for Studio Ghibli isometric city cores
 * using Cloudflare Workers AI (@cf/black-forest-labs/flux-2-klein-9b) with dual-image
 * conditioning:
 *   - input_image_0: refs/<slug>/<slug>-ref-<qx>-<qy>.jpg (exact geographic layout)
 *   - input_image_1: ghibli_ref.jpg (exact Studio Ghibli pixel-art palette & style)
 *
 * Zero external npm dependencies (uses Node 22 built-in fetch + FormData + Blob).
 * Saves outputs to artwork/<slug>/<slug>-ai-<qx>-<qy>.jpg and updates state/patched.json.
 * Exits cleanly on HTTP 429 / quota limit so the next scheduled run resumes automatically.
 */

import fs from "node:fs";
import path from "node:path";
import { requirePreflight, requirePostflightPassed } from "./lib/gate_enforce.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const TARGETS_PATH = path.join(ROOT, "targets.json");
const STATE_PATH = path.join(ROOT, "state", "patched.json");
const STYLE_REF_PATH = path.join(ROOT, "studioghibli_ref.jpg");
const REFS_DIR = path.join(ROOT, "refs");
const ARTWORK_DIR = path.join(ROOT, "artwork");

const MODEL = process.env.CF_AI_MODEL || "@cf/black-forest-labs/flux-2-klein-9b";
const QUAD_NAMES = { "0,0": "NW", "1,0": "NE", "0,1": "SW", "1,1": "SE" };

function parseArgs(argv) {
  let limit = Number(process.env.WAVE_LIMIT || 5);
  let cities = (process.env.WAVE_CITIES || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const a of argv) {
    if (a.startsWith("--limit=")) limit = Math.max(1, Number(a.slice(8)) || 5);
    else if (a.startsWith("--cities=")) {
      cities = a.slice(9).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    }
  }
  return { limit, cities };
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) return { updatedAt: "", completed: {} };
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return { updatedAt: "", completed: {} };
  }
}

function saveState(state) {
  state.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n");
}

function buildPrompt(slug, qx, qy) {
  const quad = QUAD_NAMES[`${qx},${qy}`];
  return (
    `Transform image 0 (orthographic isometric city map of ${slug}, ${quad} quadrant) into the exact crisp ` +
    `hand-drawn Studio Ghibli pixel-art and cel-shaded architectural style and color palette of image 1. ` +
    `Keep every road, intersection, river, coastline, railway, park, and city block in the exact same position ` +
    `and orientation as image 0 so adjacent tiles stitch seamlessly. Render crisp, distinct 3D isometric buildings ` +
    `(not a blur) with dark slate-teal outlines (#1e313d), sunlit cream-white stucco walls (#f5f2e1), cool ` +
    `slate-teal shaded sides (#446273), mossy meadow-green and mint-teal rooftops (#6ea855, #4db3a2), ` +
    `occasional warm terracotta brick roofs (#cc6b47), calm warm sandy-beige roads (#d6b68b), mint-teal water ` +
    `(#4db3a2), lush stepped green park trees with marigold orange flowers (#e8a848), and subtle map-scale ` +
    `Studio Ghibli touches (a tiny Totoro in a park clearing or black cat Jiji on a terracotta roof). ` +
    `Full-bleed edge-to-edge isometric map tile, no borders, no frames, no text, no sky horizon.`
  );
}

function isQuotaError(status, msg) {
  const u = String(msg || "").toUpperCase();
  return status === 429 || u.includes("429") || u.includes("QUOTA") || u.includes("RATE LIMIT") || u.includes("LIMIT EXCEEDED");
}

async function generateQuadrant(accountId, token, styleBuf, slug, qx, qy) {
  const refPath = path.join(REFS_DIR, slug, `${slug}-ref-${qx}-${qy}.jpg`);
  if (!fs.existsSync(refPath)) throw new Error(`Missing ref image: ${refPath}`);
  const refBuf = fs.readFileSync(refPath);

  const form = new FormData();
  form.append("prompt", buildPrompt(slug, qx, qy));
  form.append("input_image_0", new Blob([refBuf], { type: "image/jpeg" }), `${slug}-ref-${qx}-${qy}.jpg`);
  form.append("input_image_1", new Blob([styleBuf], { type: "image/jpeg" }), "ghibli_ref.jpg");
  form.append("width", "1024");
  form.append("height", "1024");

  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });

  const ct = res.headers.get("content-type") || "";
  if (!res.ok) {
    const txt = (await res.text()).slice(0, 400);
    const err = new Error(`HTTP ${res.status}: ${txt}`);
    err.status = res.status;
    throw err;
  }

  let imgBuf;
  if (ct.includes("application/json")) {
    const j = await res.json();
    const b64 = j?.result?.image;
    if (!b64) throw new Error(`No image in JSON response for ${slug} (${qx},${qy})`);
    imgBuf = Buffer.from(b64, "base64");
  } else {
    imgBuf = Buffer.from(await res.arrayBuffer());
  }

  const outDir = path.join(ARTWORK_DIR, slug);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `${slug}-ai-${qx}-${qy}.jpg`);
  fs.writeFileSync(outPath, imgBuf);
  console.log(`  [OK] ${path.relative(ROOT, outPath)} (${(imgBuf.length / 1024).toFixed(0)} KB)`);
  return outPath;
}

async function main() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) {
    console.error("Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN secret.");
    process.exit(1);
  }

  const { limit, cities } = parseArgs(process.argv.slice(2));
  const targets = JSON.parse(fs.readFileSync(TARGETS_PATH, "utf8"));
  const state = loadState();
  const doneSet = new Set(Object.keys(state.completed || {}));

  const queue = (cities.length > 0 ? cities : targets)
    .filter((slug) => !doneSet.has(slug))
    .slice(0, limit);

  console.log(`=== Studio Ghibli Artwork Wave (Cloudflare Workers AI: ${MODEL}) ===`);
  console.log(`Completed: ${doneSet.size}/${targets.length} | Queued this run: ${queue.length} (${queue.join(", ") || "none"})`);

  if (queue.length === 0) {
    console.log("All 137 cities are complete!");
    return;
  }

  // Gate stage 1 is mandatory: every quadrant this run would pay for must be
  // cleared by a preflight artifact before the first generation call.
  const gateUnits = queue.flatMap((slug) => [0, 1].flatMap((qy) => [0, 1].map((qx) => slug + "/" + qx + "-" + qy)));
  requirePreflight({ units: gateUnits, label: "generate_ghibli_wave" });

  const styleBuf = fs.readFileSync(STYLE_REF_PATH);

  let hitQuota = false;
  let newFiles = 0;
  for (const slug of queue) {
    console.log(`\n--- City: ${slug} ---`);
    let okCount = 0;
    for (const qy of [0, 1]) {
      for (const qx of [0, 1]) {
        const existing = ["jpg", "png"].some((ext) =>
          fs.existsSync(path.join(ARTWORK_DIR, slug, `${slug}-ai-${qx}-${qy}.${ext}`)),
        );
        if (existing) {
          okCount++;
          continue;
        }
        try {
          await generateQuadrant(accountId, token, styleBuf, slug, qx, qy);
          okCount++;
          newFiles++;
        } catch (err) {
          console.error(`  [ERR] ${slug} (${qx},${qy}): ${err.message}`);
          if (isQuotaError(err.status, err.message)) {
            console.log("  Quota/rate limit reached — stopping wave cleanly to preserve progress.");
            hitQuota = true;
            break;
          }
        }
      }
      if (hitQuota) break;
    }

    if (okCount === 4) {
      state.completed[slug] = { status: "ok", quads: 4, model: MODEL, generatedAt: new Date().toISOString() };
      saveState(state);
      console.log(`  [DONE] ${slug} (4/4 quadrants saved)`);
    }
    if (hitQuota) break;
  }

  if (newFiles > 0) saveState(state);
  console.log(`\nTotal completed: ${Object.keys(state.completed).length}/${targets.length} (new quadrants: ${newFiles})`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
