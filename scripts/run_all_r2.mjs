/**
 * scripts/run_all_r2.mjs
 *
 * Theme-driven Cloudflare Workers AI (@cf/black-forest-labs/flux-2-klein-9b) -> Cloudflare R2 pipeline.
 * Supports THEME=studioghibli | cyberpunk | sinosphere | isometric | rainforest (or --theme=<name>).
 *
 * For each remaining city in targets.json:
 *  1. Generates 4 high-res 1024x1024 quadrants using dual-image FLUX.2 Klein 9B (auto-retry with FLUX.2 Dev on 3030/5xx).
 *  2. Saves raw AI quadrants to R2: globe/data/<slug>-2d/<theme>-ai/<slug>-ai-<qx>-<qy>.jpg
 *  3. Downloads globe/data/<slug>-2d/<slug>-<baseSuffix|theme>.pmtiles from R2.
 *  4. Seam-blends the 2048x2048 mosaic with sharp, slices z14/z15/z16 tiles, refreshes z13/z12 parents,
 *     verifies PMTiles v3, and uploads directly back to globe/data/<slug>-2d/<slug>-<theme>.pmtiles.
 *  5. Records completion in state/r2-patched[-<theme>].json (tiny JSON only — zero binary bloat in Git).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { FileSource, PMTiles } from "pmtiles";
import { verifyPmtilesV3, writePmtilesV3 } from "./lib/pmtiles_v3_writer.mjs";
import { THEMES } from "./lib/themes.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const TARGETS_PATH = path.join(ROOT, "targets.json");
const REFS_DIR = path.join(ROOT, "refs");
const ARTWORK_DIR = path.join(ROOT, "artwork");
const TMP_DIR = path.join(os.tmpdir(), "isometric-r2");

const MODEL = process.env.CF_AI_MODEL || "@cf/black-forest-labs/flux-2-klein-9b";
const FALLBACK_MODEL = "@cf/black-forest-labs/flux-2-dev";
const QUAD_NAMES = { "0,0": "NW", "1,0": "NE", "0,1": "SW", "1,1": "SE" };

function resolveTheme() {
  const arg = process.argv.find((a) => a.startsWith("--theme="));
  const key = (arg ? arg.slice(8) : process.env.THEME || "studioghibli").trim().toLowerCase();
  const cfg = THEMES[key];
  if (!cfg) throw new Error(`Unknown theme "${key}". Valid: ${Object.keys(THEMES).join(", ")}`);
  return cfg;
}

function loadState(statePath, alreadyOnR2) {
  if (!fs.existsSync(statePath)) {
    const completed = {};
    for (const s of alreadyOnR2) completed[s] = { status: "ok", source: "initial" };
    return { updatedAt: "", completed };
  }
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { updatedAt: "", completed: {} };
  }
}

function saveState(statePath, state) {
  state.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
}

async function callCfAiModel(accountId, token, model, prompt, refBuf, styleBuf, styleMime, styleName, slug, qx, qy) {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([refBuf], { type: "image/jpeg" }), `${slug}-ref-${qx}-${qy}.jpg`);
  form.append("input_image_1", new Blob([styleBuf], { type: styleMime }), styleName);
  form.append("width", "1024");
  form.append("height", "1024");

  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) {
    const err = new Error(`CF AI HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const j = await res.json();
    if (!j?.result?.image) throw new Error(`No image in CF AI JSON for ${slug} (${qx},${qy})`);
    return Buffer.from(j.result.image, "base64");
  }
  return Buffer.from(await res.arrayBuffer());
}

async function generateQuadrant(theme, accountId, token, styleBuf, slug, qx, qy) {
  if (theme.suffix === "studioghibli") {
    const localArt = path.join(ARTWORK_DIR, slug, `${slug}-ai-${qx}-${qy}.jpg`);
    if (fs.existsSync(localArt)) return fs.readFileSync(localArt);
  }

  const refPath = path.join(REFS_DIR, slug, `${slug}-ref-${qx}-${qy}.jpg`);
  if (!fs.existsSync(refPath)) throw new Error(`Missing ref image: ${refPath}`);
  const refBuf = fs.readFileSync(refPath);
  const quad = QUAD_NAMES[`${qx},${qy}`];
  const prompt = theme.prompt(slug, quad);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await callCfAiModel(accountId, token, MODEL, prompt, refBuf, styleBuf, theme.styleMime, theme.styleRef, slug, qx, qy);
    } catch (err) {
      const msg = String(err?.message || "");
      const isRateLimit = err.status === 429 || msg.includes("3040");
      if (isRateLimit && attempt < maxAttempts) {
        const delayMs = Math.round(5000 * 2 ** (attempt - 1) + Math.random() * 2000);
        console.warn(`  [RETRY 429 #${attempt}/${maxAttempts - 1} in ${(delayMs / 1000).toFixed(1)}s] ${slug} (${qx},${qy})`);
        await sleep(delayMs);
        continue;
      }
      if (msg.includes("3030") || err.status >= 500) {
        console.warn(`  [RETRY -> ${FALLBACK_MODEL}] ${slug} (${qx},${qy}) after: ${msg.slice(0, 120)}`);
        return await callCfAiModel(accountId, token, FALLBACK_MODEL, theme.safePrompt(slug), refBuf, styleBuf, theme.styleMime, theme.styleRef, slug, qx, qy);
      }
      throw err;
    }
  }
}

async function streamToBuffer(body) {
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function enumerateAllTiles(pm, h) {
  const map = new Map();
  for (let z = h.minZoom; z <= h.maxZoom; z++) {
    const n = 2 ** z;
    const minX = Math.max(0, Math.floor(((h.minLon + 180) / 360) * n));
    const maxX = Math.min(n - 1, Math.floor(((h.maxLon + 180) / 360) * n));
    const latToY = (lat) => {
      const rad = (lat * Math.PI) / 180;
      return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
    };
    const minY = Math.max(0, latToY(h.maxLat));
    const maxY = Math.min(n - 1, latToY(h.minLat));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const res = await pm.getZxy(z, x, y);
        if (res && res.data) map.set(`${z}/${x}/${y}`, { z, x, y, data: Buffer.from(res.data) });
      }
    }
  }
  return map;
}

async function stitchAndBlendMosaic(quads, bg) {
  const Q = 1024;
  const M = 2048;
  const composites = await Promise.all(
    quads.map(async (q) => ({
      input: await sharp(q.buf).resize(Q, Q, { fit: "fill" }).toBuffer(),
      left: q.dx * Q,
      top: q.dy * Q,
    })),
  );
  const { data, info } = await sharp({
    create: { width: M, height: M, channels: 4, background: bg },
  })
    .composite(composites)
    .raw()
    .toBuffer({ resolveWithObject: true });

  const band = 12;
  for (let y = 0; y < M; y++) {
    for (let k = -band; k < band; k++) {
      const idx = (y * M + Q + k) * 4;
      const refL = (y * M + Q - band) * 4;
      const refR = (y * M + Q + band) * 4;
      const t = (k + band) / (band * 2);
      const w = 1 - Math.abs(k) / band;
      for (let c = 0; c < 3; c++) {
        data[idx + c] = Math.round(data[idx + c] * (1 - 0.55 * w) + (data[refL + c] * (1 - t) + data[refR + c] * t) * (0.55 * w));
      }
    }
  }
  for (let x = 0; x < M; x++) {
    for (let k = -band; k < band; k++) {
      const idx = ((Q + k) * M + x) * 4;
      const refT = ((Q - band) * M + x) * 4;
      const refB = ((Q + band) * M + x) * 4;
      const t = (k + band) / (band * 2);
      const w = 1 - Math.abs(k) / band;
      for (let c = 0; c < 3; c++) {
        data[idx + c] = Math.round(data[idx + c] * (1 - 0.55 * w) + (data[refT + c] * (1 - t) + data[refB + c] * t) * (0.55 * w));
      }
    }
  }
  return { raw: data, width: info.width, height: info.height, channels: info.channels };
}

async function downsampleParent(tileMap, childZ, parentZ, px, py, bg) {
  const composites = [];
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const ch = tileMap.get(`${childZ}/${px * 2 + dx}/${py * 2 + dy}`);
      if (ch) {
        composites.push({ input: await sharp(ch.data).resize(256, 256).toBuffer(), left: dx * 256, top: dy * 256 });
      }
    }
  }
  if (composites.length === 0) return;
  const outBuf = await sharp({ create: { width: 512, height: 512, channels: 4, background: bg } })
    .composite(composites)
    .webp({ quality: 88 })
    .toBuffer();
  tileMap.set(`${parentZ}/${px}/${py}`, { z: parentZ, x: px, y: py, data: outBuf });
}

async function processCity(theme, s3, accountId, cfToken, styleBuf, slug) {
  const t0 = Date.now();
  const quads = [];
  for (const dy of [0, 1]) {
    for (const dx of [0, 1]) {
      const buf = await generateQuadrant(theme, accountId, cfToken, styleBuf, slug, dx, dy);
      quads.push({ dx, dy, buf });
      await s3.send(
        new PutObjectCommand({
          Bucket: "globe",
          Key: `data/${slug}-2d/${theme.suffix}-ai/${slug}-ai-${dx}-${dy}.jpg`,
          Body: buf,
          ContentType: "image/jpeg",
          CacheControl: "public, max-age=604800",
        }),
      );
    }
  }

  const baseKey = `data/${slug}-2d/${slug}-${theme.baseSuffix || theme.suffix}.pmtiles`;
  const pmKey = `data/${slug}-2d/${slug}-${theme.suffix}.pmtiles`;
  const obj = await s3.send(new GetObjectCommand({ Bucket: "globe", Key: baseKey }));
  const pmBuf = await streamToBuffer(obj.Body);
  const pm = new PMTiles(new FileSource(new Blob([pmBuf])));
  const h = await pm.getHeader();
  const meta = (await pm.getMetadata()) || {};
  const tileMap = await enumerateAllTiles(pm, h);

  const n14 = 2 ** 14;
  const x14 = Math.floor(((h.centerLon + 180) / 360) * n14);
  const rad = (h.centerLat * Math.PI) / 180;
  const y14 = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n14);

  const mosaic = await stitchAndBlendMosaic(quads, theme.bg);
  const maxOffset = Math.min(2, Math.max(0, h.maxZoom - 14));
  for (let offset = 0; offset <= maxOffset; offset++) {
    const z = 14 + offset;
    const n = 2 ** offset;
    const sw = 2048 / n;
    for (let ty = 0; ty < n; ty++) {
      for (let tx = 0; tx < n; tx++) {
        const tileBuf = await sharp(mosaic.raw, { raw: { width: 2048, height: 2048, channels: 4 } })
          .extract({ left: Math.round(tx * sw), top: Math.round(ty * sw), width: Math.round(sw), height: Math.round(sw) })
          .resize(512, 512)
          .webp({ quality: 90 })
          .toBuffer();
        tileMap.set(`${z}/${x14 * n + tx}/${y14 * n + ty}`, { z, x: x14 * n + tx, y: y14 * n + ty, data: tileBuf });
      }
    }
  }

  const x13 = Math.floor(x14 / 2), y13 = Math.floor(y14 / 2);
  await downsampleParent(tileMap, 14, 13, x13, y13, theme.bg);
  await downsampleParent(tileMap, 13, 12, Math.floor(x13 / 2), Math.floor(y13 / 2), theme.bg);

  fs.mkdirSync(TMP_DIR, { recursive: true });
  const tmpOut = path.join(TMP_DIR, `${slug}-${theme.suffix}.pmtiles`);
  writePmtilesV3(tmpOut, [...tileMap.values()], {
    minZoom: h.minZoom,
    maxZoom: h.maxZoom,
    bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat],
    center: [h.centerLon, h.centerLat],
    centerZoom: h.centerZoom,
    tileType: 4,
    metadata: { ...meta, name: `${slug} ${theme.label} (FLUX.2 AI Core)` },
  });

  const sampleZ = Math.min(16, h.maxZoom);
  const mult = 2 ** (sampleZ - 14);
  const ver = await verifyPmtilesV3(tmpOut, { z: sampleZ, x: x14 * mult, y: y14 * mult });
  const outBody = fs.readFileSync(tmpOut);
  await s3.send(
    new PutObjectCommand({
      Bucket: "globe",
      Key: pmKey,
      Body: outBody,
      ContentType: "application/octet-stream",
      CacheControl: "public, max-age=604800, s-maxage=604800, stale-while-revalidate=86400",
    }),
  );
  fs.rmSync(tmpOut, { force: true });

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`  [R2 OK] ${slug} -> globe/${pmKey} (${(outBody.length / 1024 / 1024).toFixed(2)} MB, ${ver.numTiles} tiles, ${sec}s)`);
}

async function main() {
  const theme = resolveTheme();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfToken = process.env.CLOUDFLARE_API_TOKEN;
  const r2Key = process.env.R2_DATALAKE_ACCESS_KEY_ID;
  const r2Secret = process.env.R2_DATALAKE_SECRET_ACCESS_KEY;
  if (!accountId || !cfToken || !r2Key || !r2Secret) {
    throw new Error("Missing Cloudflare / R2 secrets.");
  }

  const concurrency = Math.max(1, Math.min(4, Number(process.env.WAVE_CONCURRENCY || 3)));
  const limit = Number(process.env.WAVE_LIMIT || 0);
  const filterCities = (process.env.WAVE_CITIES || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

  const statePath = path.join(ROOT, theme.stateFile);
  const targets = JSON.parse(fs.readFileSync(TARGETS_PATH, "utf8"));
  const state = loadState(statePath, theme.alreadyOnR2);
  const doneSet = new Set(Object.keys(state.completed || {}));

  let queue = (filterCities.length > 0 ? filterCities : targets).filter((s) => !doneSet.has(s));
  if (limit > 0) queue = queue.slice(0, limit);

  console.log(`=== ${theme.label} FLUX.2 -> R2 globe Direct Pipeline ===`);
  console.log(`Completed: ${doneSet.size}/${targets.length} | Queued now: ${queue.length} | Concurrency: ${concurrency}`);
  if (queue.length === 0) return;

  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: r2Key, secretAccessKey: r2Secret },
  });
  const styleBuf = fs.readFileSync(path.join(ROOT, theme.styleRef));

  let ok = 0, fail = 0;
  async function worker() {
    while (queue.length > 0) {
      const slug = queue.shift();
      try {
        await processCity(theme, s3, accountId, cfToken, styleBuf, slug);
        state.completed[slug] = { status: "ok", model: MODEL, r2At: new Date().toISOString() };
        saveState(statePath, state);
        ok++;
      } catch (err) {
        console.error(`  [FAIL] ${slug}: ${err.message}`);
        fail++;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
  console.log(`\n=== DONE (${theme.suffix}): ok=${ok}, fail=${fail}, total_r2=${Object.keys(state.completed).length}/${targets.length} ===`);
  if (fail > 0 && ok === 0) process.exit(1);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
