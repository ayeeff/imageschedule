/**
 * freetodo/scripts/run_daily_suburb.mjs
 *
 * Free-tier daily Workers AI (@cf/black-forest-labs/flux-2-klein-4b) runner.
 * Capped at SUBURBS_PER_RUN suburbs x 5 styles using the lower-tier Klein 4B model (default 1, set 10 for 50 tiles/day):
 *   1. Picks the next unchecked `- [ ] Suburb (lat, lon)` from freetodo/imgtodo.md.
 *   2. Fetches 1024x1024 satellite reference + ground-truth OSM water mask from R2.
 *   3. Renders all 5 styles (isometric, studioghibli, cyberpunk, sinosphere, rainforest).
 *   4. Saves finished JPGs to GitHub repo (`freetodo/renders/<slug>/...`) AND R2 (`data/<slug>-2d/suburb-ai/...`).
 *   5. Patches each render into `globe/data/<slug>-2d/<slug>-<style>.pmtiles`.
 *   6. Marks the suburb `[x]` in `freetodo/imgtodo.md`.
 */

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { THEMES } from "../../scripts/lib/themes.mjs";
import { buildZ14WaterMask, applyWaterMaskToTile } from "../../scripts/lib/water_mask.mjs";
import { lngLatToTile, loadR2Pmtiles, buildSatRefTile, patchTileIntoPmtiles } from "./lib/pmtiles_patch.mjs";
import { regenerateFile } from "./imgtodo_status.mjs";

const FREETODO_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(FREETODO_DIR, "..");
const TODO_PATH = path.join(FREETODO_DIR, "imgtodo.md");
const MODEL = process.env.CF_AI_MODEL || "@cf/black-forest-labs/flux-2-klein-4b";
const STYLES = ["isometric", "studioghibli", "cyberpunk", "sinosphere", "rainforest"];
const DRY_RUN = process.argv.includes("--dry-run");
const SUBURBS_PER_RUN = Math.max(1, parseInt(process.env.SUBURBS_PER_RUN || "1", 10) || 1);
const WATER_PROMPT_SUFFIX = " CRITICAL: Preserve all open ocean, bay, harbor, lake, and river water areas strictly as calm empty stylized water matching the palette — NEVER draw buildings, skyscrapers, or city blocks on water.";

function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

export function parseNextSuburb(mdText) {
  const lines = mdText.split(/\r?\n/);
  let currentCity = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const cityMatch = line.match(/^\s*-\s+\*\*([a-z0-9-]+)\*\*/);
    if (cityMatch) {
      currentCity = cityMatch[1].toLowerCase();
      continue;
    }
    if (!currentCity) continue;
    if (line.includes("✅")) continue; // any layer already rendered (e.g. hand-made Nano tiles): never overwrite
    const itemMatch = line.match(/^(\s*-\s+)\[ \]\s+(.+?)\s+\(`(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)`\)(.*)$/);
    if (itemMatch) {
      const name = itemMatch[2].trim();
      const lat = Number(itemMatch[3]);
      const lon = Number(itemMatch[4]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        return { lineIdx: i, city: currentCity, name, suburbSlug: slugify(name), lat, lon, rawLine: line };
      }
    }
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callFluxAi(accountId, token, theme, citySlug, suburbName, refBuf, styleBuf, hasWater) {
  const prompt = theme.prompt(`${suburbName}, ${citySlug}`, "z14") + (hasWater ? WATER_PROMPT_SUFFIX : "");
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("input_image_0", new Blob([refBuf], { type: "image/jpeg" }), `${citySlug}-ref.jpg`);
    form.append("input_image_1", new Blob([styleBuf], { type: theme.styleMime }), theme.styleRef);
    form.append("width", "1024");
    form.append("height", "1024");

    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    if (res.ok) {
      const ct = res.headers.get("content-type") || "";
      let outBuf;
      if (ct.includes("application/json")) {
        const j = await res.json();
        if (!j?.result?.image) throw new Error(`No image in CF AI JSON for ${citySlug}/${suburbName} (${theme.suffix})`);
        outBuf = Buffer.from(j.result.image, "base64");
      } else {
        outBuf = Buffer.from(await res.arrayBuffer());
      }
      let img = sharp(outBuf).resize(1024, 1024, { fit: "fill" });
      if (theme.modulate) img = img.modulate(theme.modulate);
      return await img.jpeg({ quality: 92 }).toBuffer();
    }
    const errText = (await res.text()).slice(0, 240);
    if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
      const delayMs = Math.round(4000 * 2 ** (attempt - 1));
      console.warn(`  [RETRY #${attempt} HTTP ${res.status} in ${delayMs / 1000}s] ${theme.suffix}: ${errText}`);
      await sleep(delayMs);
      continue;
    }
    throw new Error(`CF AI HTTP ${res.status} (${theme.suffix}): ${errText}`);
  }
}

async function renderOneSuburb() {
  const mdText = fs.readFileSync(TODO_PATH, "utf8");
  const target = parseNextSuburb(mdText);
  if (!target) {
    console.log("All suburbs in freetodo/imgtodo.md are complete!");
    return;
  }

  const { x: x14, y: y14 } = lngLatToTile(target.lon, target.lat, 14);
  console.log(`=== Free-Tier Daily Suburb Runner (${SUBURBS_PER_RUN} suburb(s) x 5 styles = ${SUBURBS_PER_RUN * 5} tiles) ===`);
  console.log(`Next target: [${target.city}] ${target.name} (${target.lat}, ${target.lon}) -> z14/${x14}/${y14}`);
  if (DRY_RUN) {
    console.log("[DRY RUN] Stopping before API/R2 calls.");
    return;
  }

  // Strip BOM / zero-width / whitespace characters that sneak into pasted secrets
  const clean = (v) => (v || "").replace(/[\uFEFF\u200B-\u200D\u2060]/g, "").trim();
  const accountId = clean(process.env.CLOUDFLARE_ACCOUNT_ID);
  const cfToken = clean(process.env.CLOUDFLARE_API_TOKEN);
  const r2Key = clean(process.env.R2_DATALAKE_ACCESS_KEY_ID);
  const r2Secret = clean(process.env.R2_DATALAKE_SECRET_ACCESS_KEY);
  if (!accountId || !cfToken || !r2Key || !r2Secret) {
    throw new Error("Missing CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN / R2_DATALAKE_* secrets.");
  }

  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: r2Key, secretAccessKey: r2Secret },
  });

  const [satPm, vecPm] = await Promise.all([
    loadR2Pmtiles(s3, `data/${target.city}-2d/${target.city}-satellite.pmtiles`),
    loadR2Pmtiles(s3, `data/${target.city}-2d/${target.city}.pmtiles`),
  ]);

  const satRefBuf = await buildSatRefTile(satPm, x14, y14);
  const waterInfo = await buildZ14WaterMask(vecPm, x14, y14, 1024);
  const wf = waterInfo ? waterInfo.waterFraction : 0;
  console.log(`  Satellite ref ready (${(satRefBuf.length / 1024).toFixed(1)} KB), OSM water=${(wf * 100).toFixed(1)}%`);

  const repoOutDir = path.join(FREETODO_DIR, "renders", target.city);
  fs.mkdirSync(repoOutDir, { recursive: true });

  for (const style of STYLES) {
    const theme = THEMES[style];
    const styleBuf = fs.readFileSync(path.join(REPO_ROOT, theme.styleRef));
    let outBuf;
    if (wf >= 0.96 && !waterInfo?.hasBridgesOverWater) {
      console.log(`  [${style}] Pure open sea (>=96%, no bridges), skipping AI and generating stylized water`);
      outBuf = await applyWaterMaskToTile(null, waterInfo.mask, x14, y14, style, 1024);
    } else {
      console.log(`  [${style}] Generating 1024x1024 via ${MODEL} using ${theme.styleRef}...`);
      outBuf = await callFluxAi(accountId, cfToken, theme, target.city, target.name, satRefBuf, styleBuf, wf >= 0.02);
    }

    // 1. Save finished JPG to GitHub repo freetodo/renders/<slug>/
    const fileName = `${target.suburbSlug}-z14-${x14}-${y14}-${style}.jpg`;
    const localPath = path.join(repoOutDir, fileName);
    fs.writeFileSync(localPath, outBuf);

    // 2. Upload finished JPG to R2 globe/data/<slug>-2d/suburb-ai/
    const r2ImgKey = `data/${target.city}-2d/suburb-ai/${fileName}`;
    await s3.send(new PutObjectCommand({
      Bucket: "globe",
      Key: r2ImgKey,
      Body: outBuf,
      ContentType: "image/jpeg",
      CacheControl: "public, max-age=604800, stale-while-revalidate=86400",
    }));

    // 3. Patch directly into R2 globe/data/<slug>-2d/<slug>-<style>.pmtiles
    const patched = await patchTileIntoPmtiles(s3, target.city, style, x14, y14, outBuf);
    console.log(`  [OK ${style}] GitHub: freetodo/renders/${target.city}/${fileName} | R2: ${r2ImgKey} | PMTiles: ${patched ? `${patched.sizeMb}MB (${patched.numTiles} tiles)` : "skipped"}`);
  }

  // 4. Rebuild per-layer status for every suburb from the JPGs in freetodo/renders/
  const ghRepo = process.env.GITHUB_REPOSITORY || "ayeeff/imageschedule";
  const res = regenerateFile(TODO_PATH, path.join(FREETODO_DIR, "renders"), `https://github.com/${ghRepo}/blob/main/freetodo/renders`);
  console.log(`\n[DONE] "${target.name}" (${target.city}) rendered; imgtodo.md status: ${res.complete}/${res.suburbs} suburbs complete`);
}

async function main() {
  for (let i = 0; i < SUBURBS_PER_RUN; i++) {
    await renderOneSuburb();
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
