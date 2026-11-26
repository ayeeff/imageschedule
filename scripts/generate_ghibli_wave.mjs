/**
 * scripts/generate_ghibli_wave.mjs
 *
 * Scheduled GitHub Actions artwork generator for Studio Ghibli isometric city cores.
 * Reads targets.json + state/patched.json, generates 4 quadrants (2x2) per city using
 * @google/genai (gemini-2.5-flash-image) conditioned on:
 *   - refs/<slug>/<slug>-ref-<qx>-<qy>.jpg (geographic layout)
 *   - ghibli_ref.jpg (exact Studio Ghibli pixel-art color scheme & style)
 * Saves outputs to artwork/<slug>/<slug>-ai-<qx>-<qy>.jpg and updates state/patched.json.
 * Exits cleanly on HTTP 429 / RESOURCE_EXHAUSTED so the next scheduled run resumes automatically.
 */

import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";

const ROOT = path.resolve(import.meta.dirname, "..");
const TARGETS_PATH = path.join(ROOT, "targets.json");
const STATE_PATH = path.join(ROOT, "state", "patched.json");
const STYLE_REF_PATH = path.join(ROOT, "ghibli_ref.jpg");
const REFS_DIR = path.join(ROOT, "refs");
const ARTWORK_DIR = path.join(ROOT, "artwork");

const MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
const QUAD_NAMES = { "0,0": "NW", "1,0": "NE", "0,1": "SW", "1,1": "SE" };

function parseArgs(argv) {
  let limit = Number(process.env.WAVE_LIMIT || 3);
  let cities = (process.env.WAVE_CITIES || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const a of argv) {
    if (a.startsWith("--limit=")) limit = Math.max(1, Number(a.slice(8)) || 3);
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
  return [
    `Generate a 1:1 square high-resolution crisp isometric pixel-art / cel-shaded architectural map tile for the ${quad} quadrant (${qx},${qy}) of central ${slug}.`,
    `Image 1 is the exact geographic layout to preserve; Image 2 is the exact Studio Ghibli pixel-art color palette and architectural style to match.`,
    `CRITICAL REQUIREMENTS:`,
    `1. Exact geographic alignment: keep every road, intersection, park, river, coastline, railway, and city block in the exact same position and orientation as Image 1.`,
    `2. Crisp, distinct individual 3D isometric buildings (NOT a blur): dark slate-teal outlines (#1e313d), sunlit cream-white stucco walls (#f5f2e1), cool slate-teal shaded sides (#446273 / #334e5e), tidy dark windows, mossy meadow-green & mint-teal rooftops (#6ea855 / #4db3a2), and occasional warm terracotta brick roofs (#cc6b47).`,
    `3. Exact Image 2 color scheme: calm warm sandy-beige roads (#d6b68b / #c49f74), mint-teal water (#4db3a2), lush stepped green park trees (#86bd60 / #437544) with warm marigold accents (#e8a848).`,
    `4. Subtle Studio Ghibli touches: tiny map-scale Totoro in a green park clearing, tiny black cat Jiji on a terracotta roof, or tiny soot sprites near shaded alleys.`,
    `5. Full-bleed edge-to-edge orthographic isometric map tile: NO borders, NO frames, NO text, NO sky horizon.`,
  ].join("\n");
}

function isQuotaError(err) {
  const msg = String(err?.message || err || "").toUpperCase();
  return msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED") || msg.includes("QUOTA");
}

async function generateQuadrant(ai, styleB64, slug, qx, qy) {
  const refPath = path.join(REFS_DIR, slug, `${slug}-ref-${qx}-${qy}.jpg`);
  if (!fs.existsSync(refPath)) throw new Error(`Missing ref image: ${refPath}`);
  const refB64 = fs.readFileSync(refPath).toString("base64");

  const res = await ai.models.generateContent({
    model: MODEL,
    config: {
      responseModalities: ["TEXT", "IMAGE"],
    },
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: "image/jpeg", data: refB64 } },
          { inlineData: { mimeType: "image/jpeg", data: styleB64 } },
          { text: buildPrompt(slug, qx, qy) },
        ],
      },
    ],
  });

  const parts = res?.candidates?.[0]?.content?.parts || [];
  const imgPart = parts.find((p) => p.inlineData?.data);
  if (!imgPart) {
    throw new Error(`Model returned no image data for ${slug} (${qx},${qy})`);
  }
  const ext = (imgPart.inlineData.mimeType || "").includes("png") ? "png" : "jpg";
  const outDir = path.join(ARTWORK_DIR, slug);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `${slug}-ai-${qx}-${qy}.${ext}`);
  fs.writeFileSync(outPath, Buffer.from(imgPart.inlineData.data, "base64"));
  console.log(`  [OK] ${path.relative(ROOT, outPath)} (${(fs.statSync(outPath).size / 1024).toFixed(0)} KB)`);
  return outPath;
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.error("Missing GEMINI_API_KEY environment variable. Add it in GitHub Repo Settings -> Secrets -> Actions.");
    process.exit(1);
  }

  const { limit, cities } = parseArgs(process.argv.slice(2));
  const targets = JSON.parse(fs.readFileSync(TARGETS_PATH, "utf8"));
  const state = loadState();
  const doneSet = new Set(Object.keys(state.completed || {}));

  const queue = (cities.length > 0 ? cities : targets)
    .filter((slug) => !doneSet.has(slug))
    .slice(0, limit);

  console.log(`=== Studio Ghibli Artwork Wave (model=${MODEL}) ===`);
  console.log(`Completed: ${doneSet.size}/${targets.length} | Queued this run: ${queue.length} (${queue.join(", ") || "none"})`);

  if (queue.length === 0) {
    console.log("All 137 cities are complete!");
    return;
  }

  const ai = new GoogleGenAI({ apiKey });
  const styleB64 = fs.readFileSync(STYLE_REF_PATH).toString("base64");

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
          await generateQuadrant(ai, styleB64, slug, qx, qy);
          okCount++;
          newFiles++;
        } catch (err) {
          console.error(`  [ERR] ${slug} (${qx},${qy}): ${err.message}`);
          if (isQuotaError(err)) {
            console.log("  Quota reached (429) — stopping wave cleanly to preserve progress.");
            hitQuota = true;
            break;
          }
        }
      }
      if (hitQuota) break;
    }

    if (okCount === 4) {
      state.completed[slug] = { status: "ok", quads: 4, generatedAt: new Date().toISOString() };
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
