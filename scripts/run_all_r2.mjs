/**
 * scripts/run_all_r2.mjs
 *
 * Full-PMTiles-area Cloudflare Workers AI (@cf/black-forest-labs/flux-2-klein-9b) -> Cloudflare R2 pipeline.
 * Supports THEME=studioghibli | cyberpunk | sinosphere | isometric | rainforest (or --theme=<name>).
 *
 * For every city in targets.json:
 *  1. Downloads globe/data/<slug>-2d/<slug>-<baseSuffix|theme>.pmtiles from R2 and enumerates ALL tiles.
 *  2. Builds a crisp 1024x1024 orthographic map reference for EVERY z14 tile in the entire PMTiles archive
 *     (stitching its 2x2 z15 children when present, otherwise resizing the z14 tile).
 *  3. Generates a 1024x1024 FLUX.2 Klein 9B render for EVERY z14 tile across the full city (with HTTP 429/3040
 *     exponential backoff retry and 3030/5xx FLUX.2 Dev fallback, plus optional brightness/saturation modulation).
 *  4. Assembles the full-city mosaic, seam-blends EVERY shared horizontal & vertical tile border, slices ALL
 *     existing z14/z15/z16 tiles, and downsamples ALL z13/z12 parent tiles so 100% of the PMTiles area matches
 *     with zero CBD-vs-metro seam.
 *  5. Verifies PMTiles v3, uploads directly back to globe/data/<slug>-2d/<slug>-<theme>.pmtiles, and updates
 *     state/r2-full-<theme>.json.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { S3Client, GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { FileSource, PMTiles } from "pmtiles";
import { verifyPmtilesV3, writePmtilesV3 } from "./lib/pmtiles_v3_writer.mjs";
import { THEMES } from "./lib/themes.mjs";
import { buildZ14WaterMask, applyWaterMaskToTile } from "./lib/water_mask.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const TARGETS_PATH = path.join(ROOT, "targets.json");
const TMP_DIR = path.join(os.tmpdir(), "isometric-r2");

const MODEL = process.env.CF_AI_MODEL || "@cf/black-forest-labs/flux-2-klein-9b";
const FALLBACK_MODEL = "@cf/black-forest-labs/flux-2-dev";
const TILE_PX = 1024;
const WATER_MASK_ONLY = process.argv.includes("--water-mask-only") || process.env.WATER_MASK_ONLY === "1";
const WATER_PROMPT_SUFFIX = " CRITICAL: Preserve all open ocean, sea, and wide bay water areas strictly as calm empty stylized water matching the palette — keep any real bridges intact and NEVER draw buildings, skyscrapers, or city blocks on open water.";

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
    for (const s of alreadyOnR2 || []) completed[s] = { status: "ok", source: "initial" };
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

async function callCfAiModel(accountId, token, model, prompt, refBuf, styleBuf, styleMime, styleName, slug, tag) {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([refBuf], { type: "image/jpeg" }), `${slug}-ref-${tag}.jpg`);
  form.append("input_image_1", new Blob([styleBuf], { type: styleMime }), styleName);
  form.append("width", String(TILE_PX));
  form.append("height", String(TILE_PX));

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
    if (!j?.result?.image) throw new Error(`No image in CF AI JSON for ${slug} (${tag})`);
    return Buffer.from(j.result.image, "base64");
  }
  return Buffer.from(await res.arrayBuffer());
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function generateTileAi(theme, accountId, token, styleBuf, slug, tag, refBuf, hasWater = false) {
  const prompt = theme.prompt(slug, tag) + (hasWater ? WATER_PROMPT_SUFFIX : "");
  const maxAttempts = 6;
  let outBuf;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      outBuf = await callCfAiModel(accountId, token, MODEL, prompt, refBuf, styleBuf, theme.styleMime, theme.styleRef, slug, tag);
      break;
    } catch (err) {
      const msg = String(err?.message || "");
      const isTransient = err.status === 429 || err.status === 408 || msg.includes("3040") || msg.includes("3046");
      if (isTransient && attempt < maxAttempts) {
        const delayMs = Math.round(4000 * 2 ** (attempt - 1) + Math.random() * 2000);
        console.warn(`  [RETRY ${err.status || "transient"} #${attempt}/${maxAttempts - 1} in ${(delayMs / 1000).toFixed(1)}s] ${slug} (${tag})`);
        await sleep(delayMs);
        continue;
      }
      if (msg.includes("3030") || err.status >= 500) {
        console.warn(`  [RETRY -> ${FALLBACK_MODEL}] ${slug} (${tag}) after: ${msg.slice(0, 120)}`);
        outBuf = await callCfAiModel(accountId, token, FALLBACK_MODEL, theme.safePrompt(slug), refBuf, styleBuf, theme.styleMime, theme.styleRef, slug, tag);
        break;
      }
      throw err;
    }
  }
  if (theme.modulate) {
    outBuf = await sharp(outBuf)
      .resize(TILE_PX, TILE_PX, { fit: "fill" })
      .modulate(theme.modulate)
      .jpeg({ quality: 92 })
      .toBuffer();
  }
  return outBuf;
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

async function buildZ14RefImage(satPm, fallbackTileMap, x14, y14, bg) {
  if (satPm) {
    // O(1) direct lookups on satellite.pmtiles (never enumerate its [-180..180] world bounds!)
    const satComps = [];
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const res = await satPm.getZxy(15, x14 * 2 + dx, y14 * 2 + dy);
        if (res && res.data) {
          satComps.push({
            input: await sharp(Buffer.from(res.data)).resize(512, 512, { fit: "fill" }).toBuffer(),
            left: dx * 512,
            top: dy * 512,
          });
        }
      }
    }
    if (satComps.length === 4) {
      return await sharp({ create: { width: TILE_PX, height: TILE_PX, channels: 4, background: bg } })
        .composite(satComps)
        .jpeg({ quality: 92 })
        .toBuffer();
    }
    const r14 = await satPm.getZxy(14, x14, y14);
    if (r14 && r14.data) {
      return await sharp(Buffer.from(r14.data)).resize(TILE_PX, TILE_PX, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
    }
    const r13 = await satPm.getZxy(13, Math.floor(x14 / 2), Math.floor(y14 / 2));
    if (r13 && r13.data) {
      const qx = x14 % 2, qy = y14 % 2;
      const b13 = Buffer.from(r13.data);
      const meta = await sharp(b13).metadata();
      const hw = Math.floor((meta.width || 512) / 2);
      const hh = Math.floor((meta.height || 512) / 2);
      return await sharp(b13)
        .extract({ left: qx * hw, top: qy * hh, width: hw, height: hh })
        .resize(TILE_PX, TILE_PX, { fit: "fill" })
        .jpeg({ quality: 92 })
        .toBuffer();
    }
  }

  // Fallback to base tileMap if satellite tile is absent
  const composites = [];
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const child = fallbackTileMap.get(`15/${x14 * 2 + dx}/${y14 * 2 + dy}`);
      if (child) {
        composites.push({
          input: await sharp(child.data).resize(512, 512, { fit: "fill" }).toBuffer(),
          left: dx * 512,
          top: dy * 512,
        });
      }
    }
  }
  if (composites.length === 4) {
    return await sharp({ create: { width: TILE_PX, height: TILE_PX, channels: 4, background: bg } })
      .composite(composites)
      .jpeg({ quality: 92 })
      .toBuffer();
  }
  const t14 = fallbackTileMap.get(`14/${x14}/${y14}`);
  if (t14) {
    return await sharp(t14.data).resize(TILE_PX, TILE_PX, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
  }
  throw new Error(`No reference tile available for 14/${x14}/${y14}`);
}

function harmonizeGridColors(rawTiles) {
  const landTiles = rawTiles.filter((t) => !t.isPureWater);
  if (landTiles.length < 2) return;
  const stats = landTiles.map(({ raw }) => {
    const n = raw.length / 4;
    let sr = 0, sg = 0, sb = 0;
    for (let i = 0; i < raw.length; i += 4) { sr += raw[i]; sg += raw[i + 1]; sb += raw[i + 2]; }
    const mr = sr / n, mg = sg / n, mb = sb / n;
    let vr = 0, vg = 0, vb = 0;
    for (let i = 0; i < raw.length; i += 4) {
      vr += (raw[i] - mr) ** 2;
      vg += (raw[i + 1] - mg) ** 2;
      vb += (raw[i + 2] - mb) ** 2;
    }
    return { mr, mg, mb, dr: Math.sqrt(vr / n) || 1, dg: Math.sqrt(vg / n) || 1, db: Math.sqrt(vb / n) || 1 };
  });
  const median = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const tmr = median(stats.map((s) => s.mr));
  const tmg = median(stats.map((s) => s.mg));
  const tmb = median(stats.map((s) => s.mb));
  const tdr = median(stats.map((s) => s.dr));
  const tdg = median(stats.map((s) => s.dg));
  const tdb = median(stats.map((s) => s.db));

  const alpha = 0.78;
  for (let idx = 0; idx < landTiles.length; idx++) {
    const { raw } = landTiles[idx];
    const s = stats[idx];
    const scaleR = 1 + alpha * (Math.min(1.35, Math.max(0.7, tdr / s.dr)) - 1);
    const scaleG = 1 + alpha * (Math.min(1.35, Math.max(0.7, tdg / s.dg)) - 1);
    const scaleB = 1 + alpha * (Math.min(1.35, Math.max(0.7, tdb / s.db)) - 1);
    const shiftR = alpha * (tmr - s.mr);
    const shiftG = alpha * (tmg - s.mg);
    const shiftB = alpha * (tmb - s.mb);
    for (let i = 0; i < raw.length; i += 4) {
      raw[i] = Math.max(0, Math.min(255, Math.round((raw[i] - s.mr) * scaleR + s.mr + shiftR)));
      raw[i + 1] = Math.max(0, Math.min(255, Math.round((raw[i + 1] - s.mg) * scaleG + s.mg + shiftG)));
      raw[i + 2] = Math.max(0, Math.min(255, Math.round((raw[i + 2] - s.mb) * scaleB + s.mb + shiftB)));
    }
  }
}

async function stitchAndBlendFullGrid(aiGrid, minX, minY, gridW, gridH, bg, skipHarmonize = false) {
  const W = gridW * TILE_PX;
  const H = gridH * TILE_PX;
  const rawTiles = await Promise.all(
    aiGrid.map(async (item) => {
      const { data } = await sharp(item.buf)
        .resize(TILE_PX, TILE_PX, { fit: "fill" })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return { x: item.x, y: item.y, raw: data, isPureWater: Boolean(item.isPureWater) };
    }),
  );

  // Pull any warm/cool/reddish outlier tiles toward the city's global median palette
  if (!skipHarmonize) harmonizeGridColors(rawTiles);

  const composites = rawTiles.map((item) => ({
    input: item.raw,
    raw: { width: TILE_PX, height: TILE_PX, channels: 4 },
    left: (item.x - minX) * TILE_PX,
    top: (item.y - minY) * TILE_PX,
  }));
  const { data } = await sharp({
    create: { width: W, height: H, channels: 4, background: bg },
  })
    .composite(composites)
    .raw()
    .toBuffer({ resolveWithObject: true });

  const has = new Set(aiGrid.filter((t) => !t.isPureWater).map((t) => `${t.x},${t.y}`));
  const band = skipHarmonize ? 0 : 48;

  // Smooth cosine-weighted vertical seam blend across adjacent z14 tiles
  if (band > 0) for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 1; gx < gridW; gx++) {
      if (!has.has(`${minX + gx - 1},${minY + gy}`) || !has.has(`${minX + gx},${minY + gy}`)) continue;
      const sx = gx * TILE_PX;
      const y0 = gy * TILE_PX;
      const y1 = y0 + TILE_PX;
      for (let y = y0; y < y1; y++) {
        for (let k = -band; k < band; k++) {
          const idx = (y * W + sx + k) * 4;
          const refL = (y * W + sx - band) * 4;
          const refR = (y * W + sx + band) * 4;
          const t = (k + band) / (band * 2);
          const w = 0.5 * (1 + Math.cos((Math.PI * Math.abs(k)) / band));
          for (let c = 0; c < 3; c++) {
            data[idx + c] = Math.round(data[idx + c] * (1 - 0.6 * w) + (data[refL + c] * (1 - t) + data[refR + c] * t) * (0.6 * w));
          }
        }
      }
    }
  }

  // Smooth cosine-weighted horizontal seam blend across adjacent z14 tiles
  if (band > 0) for (let gy = 1; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      if (!has.has(`${minX + gx},${minY + gy - 1}`) || !has.has(`${minX + gx},${minY + gy}`)) continue;
      const sy = gy * TILE_PX;
      const x0 = gx * TILE_PX;
      const x1 = x0 + TILE_PX;
      for (let x = x0; x < x1; x++) {
        for (let k = -band; k < band; k++) {
          const idx = ((sy + k) * W + x) * 4;
          const refT = ((sy - band) * W + x) * 4;
          const refB = ((sy + band) * W + x) * 4;
          const t = (k + band) / (band * 2);
          const w = 0.5 * (1 + Math.cos((Math.PI * Math.abs(k)) / band));
          for (let c = 0; c < 3; c++) {
            data[idx + c] = Math.round(data[idx + c] * (1 - 0.6 * w) + (data[refT + c] * (1 - t) + data[refB + c] * t) * (0.6 * w));
          }
        }
      }
    }
  }

  return { raw: data, width: W, height: H, channels: 4 };
}

async function downsampleZoomLevel(tileMap, childZ, parentZ, bg) {
  const parents = new Map();
  for (const t of tileMap.values()) {
    if (t.z !== childZ) continue;
    const px = Math.floor(t.x / 2);
    const py = Math.floor(t.y / 2);
    const k = `${px}/${py}`;
    if (!parents.has(k)) parents.set(k, { px, py });
  }
  for (const { px, py } of parents.values()) {
    const composites = [];
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const ch = tileMap.get(`${childZ}/${px * 2 + dx}/${py * 2 + dy}`);
        if (ch) {
          composites.push({ input: await sharp(ch.data).resize(256, 256).toBuffer(), left: dx * 256, top: dy * 256 });
        }
      }
    }
    if (composites.length === 0) continue;
    const outBuf = await sharp({ create: { width: 512, height: 512, channels: 4, background: bg } })
      .composite(composites)
      .webp({ quality: 88 })
      .toBuffer();
    tileMap.set(`${parentZ}/${px}/${py}`, { z: parentZ, x: px, y: py, data: outBuf });
  }
}

async function processCity(theme, s3, accountId, cfToken, styleBuf, slug, tileConcurrency) {
  const t0 = Date.now();
  const pmKey = `data/${slug}-2d/${slug}-${theme.suffix}.pmtiles`;
  const baseKey = WATER_MASK_ONLY ? pmKey : `data/${slug}-2d/${slug}-${theme.baseSuffix || theme.suffix}.pmtiles`;

  const obj = await s3.send(new GetObjectCommand({ Bucket: "globe", Key: baseKey }));
  const pmBuf = await streamToBuffer(obj.Body);
  const pm = new PMTiles(new FileSource(new Blob([pmBuf])));
  const h = await pm.getHeader();
  const meta = (await pm.getMetadata()) || {};
  const tileMap = await enumerateAllTiles(pm, h);

  // Load ground-truth OSM/Protomaps vector basemap for exact water polygon masking
  let vecPm = null;
  try {
    const vecKey = `data/${slug}-2d/${slug}.pmtiles`;
    const vecObj = await s3.send(new GetObjectCommand({ Bucket: "globe", Key: vecKey }));
    const vecBuf = await streamToBuffer(vecObj.Body);
    vecPm = new PMTiles(new FileSource(new Blob([vecBuf])));
    await vecPm.getHeader();
  } catch (err) {
    console.warn(`  [WARN] ${slug}: no vector ${slug}.pmtiles for water mask (${err.message?.slice(0, 80)})`);
  }

  // Load uniform real-world satellite basemap for O(1) direct getZxy lookups (skip in water-mask-only mode)
  let satPm = null;
  if (!WATER_MASK_ONLY) {
    try {
      const satKey = `data/${slug}-2d/${slug}-satellite.pmtiles`;
      const satObj = await s3.send(new GetObjectCommand({ Bucket: "globe", Key: satKey }));
      const satBuf = await streamToBuffer(satObj.Body);
      satPm = new PMTiles(new FileSource(new Blob([satBuf])));
      await satPm.getHeader();
    } catch (err) {
      console.warn(`  [WARN] ${slug}: no satellite.pmtiles (${err.message?.slice(0, 80)}), falling back to ${baseKey}`);
    }
  }

  const existingZ14 = [...tileMap.values()].filter((t) => t.z === 14);
  if (existingZ14.length === 0) throw new Error(`No z14 tiles found in ${baseKey}`);

  const minX = Math.min(...existingZ14.map((t) => t.x));
  const maxX = Math.max(...existingZ14.map((t) => t.x));
  const minY = Math.min(...existingZ14.map((t) => t.y));
  const maxY = Math.max(...existingZ14.map((t) => t.y));
  const gridW = maxX - minX + 1;
  const gridH = maxY - minY + 1;

  // Fill 100% of the rectangular z14 bounding box so there are ZERO missing corner/edge tiles
  const z14Tiles = [];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      z14Tiles.push({ z: 14, x, y });
    }
  }

  console.log(`  [START] ${slug} (${theme.suffix}${WATER_MASK_ONLY ? " WATER-MASK-ONLY" : ""}): ${z14Tiles.length} z14 tiles (${gridW}x${gridH} full rect, ref=${WATER_MASK_ONLY ? "existing" : (satPm ? "satellite" : "base")}, waterMask=${vecPm ? "OSM" : "none"})`);

  const aiGrid = [];
  let pureWaterCount = 0;
  let maskedCoastCount = 0;
  const pending = [...z14Tiles];
  async function tileWorker() {
    while (pending.length > 0) {
      const t = pending.shift();
      const waterInfo = await buildZ14WaterMask(vecPm, t.x, t.y, TILE_PX);
      const wf = waterInfo ? waterInfo.waterFraction : 0;
      const isPureWater = wf >= 0.96 && !waterInfo?.hasBridgesOverWater;

      let buf;
      if (isPureWater) {
        pureWaterCount++;
        buf = await applyWaterMaskToTile(null, waterInfo.mask, t.x, t.y, theme.suffix, TILE_PX);
      } else if (WATER_MASK_ONLY) {
        buf = await buildZ14RefImage(null, tileMap, t.x, t.y, theme.bg);
        if (wf >= 0.005) {
          maskedCoastCount++;
          buf = await applyWaterMaskToTile(buf, waterInfo.mask, t.x, t.y, theme.suffix, TILE_PX);
        }
      } else {
        const refBuf = await buildZ14RefImage(satPm, tileMap, t.x, t.y, theme.bg);
        const tag = `z14-${t.x}-${t.y}`;
        buf = await generateTileAi(theme, accountId, cfToken, styleBuf, slug, tag, refBuf, wf >= 0.02);
        if (wf >= 0.005) {
          maskedCoastCount++;
          buf = await applyWaterMaskToTile(buf, waterInfo.mask, t.x, t.y, theme.suffix, TILE_PX);
        }
      }
      aiGrid.push({ x: t.x, y: t.y, buf, isPureWater });
    }
  }
  await Promise.all(Array.from({ length: Math.min(tileConcurrency, pending.length) }, () => tileWorker()));
  console.log(`  [WATER] ${slug} (${theme.suffix}): ${pureWaterCount} pure-water tiles skipped AI, ${maskedCoastCount} coastal/river tiles water-masked`);
  if (WATER_MASK_ONLY && pureWaterCount === 0 && maskedCoastCount === 0) {
    console.log(`  [SKIP WATER] ${slug} (${theme.suffix}): 0 water tiles, already clean`);
    return;
  }

  const mosaic = await stitchAndBlendFullGrid(aiGrid, minX, minY, gridW, gridH, theme.bg, WATER_MASK_ONLY);
  const maxOffset = Math.min(2, Math.max(0, h.maxZoom - 14));

  for (const t14 of z14Tiles) {
    const baseLeft = (t14.x - minX) * TILE_PX;
    const baseTop = (t14.y - minY) * TILE_PX;
    for (let offset = 0; offset <= maxOffset; offset++) {
      const z = 14 + offset;
      const n = 2 ** offset;
      const sw = TILE_PX / n;
      for (let ty = 0; ty < n; ty++) {
        for (let tx = 0; tx < n; tx++) {
          const zx = t14.x * n + tx;
          const zy = t14.y * n + ty;
          const key = `${z}/${zx}/${zy}`;
          const tileBuf = await sharp(mosaic.raw, { raw: { width: mosaic.width, height: mosaic.height, channels: 4 } })
            .extract({
              left: Math.round(baseLeft + tx * sw),
              top: Math.round(baseTop + ty * sw),
              width: Math.round(sw),
              height: Math.round(sw),
            })
            .resize(512, 512)
            .webp({ quality: 88 })
            .toBuffer();
          tileMap.set(key, { z, x: zx, y: zy, data: tileBuf });
        }
      }
    }
  }

  // Refresh ALL z13 and z12 parent tiles from the full-city AI z14 layer
  if (h.minZoom <= 13) await downsampleZoomLevel(tileMap, 14, 13, theme.bg);
  if (h.minZoom <= 12) await downsampleZoomLevel(tileMap, 13, 12, theme.bg);

  fs.mkdirSync(TMP_DIR, { recursive: true });
  const tmpOut = path.join(TMP_DIR, `${slug}-${theme.suffix}.pmtiles`);
  writePmtilesV3(tmpOut, [...tileMap.values()], {
    minZoom: h.minZoom,
    maxZoom: h.maxZoom,
    bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat],
    center: [h.centerLon, h.centerLat],
    centerZoom: h.centerZoom,
    tileType: 4,
    metadata: { ...meta, name: `${slug} ${theme.label} (Full-Area FLUX.2 AI)` },
  });

  const sampleTile = z14Tiles[Math.floor(z14Tiles.length / 2)];
  const ver = await verifyPmtilesV3(tmpOut, { z: 14, x: sampleTile.x, y: sampleTile.y });

  // CRITICAL: Snapshot existing live R2 PMTiles before any destructive in-place overwrite
  const backupDay = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const backupKey = `backups/pmtiles/${backupDay}/${slug}-${theme.suffix}.pmtiles`;
  let backupExists = false;
  try {
    await s3.send(new HeadObjectCommand({ Bucket: "globe", Key: backupKey }));
    backupExists = true;
  } catch {}
  if (!backupExists) {
    try {
      await s3.send(new CopyObjectCommand({
        Bucket: "globe",
        CopySource: `globe/${pmKey}`,
        Key: backupKey,
      }));
      console.log(`  [BACKUP OK] ${pmKey} -> globe/${backupKey}`);
    } catch (bErr) {
      if (bErr?.$metadata?.httpStatusCode !== 404 && bErr?.name !== "NoSuchKey") {
        throw new Error(`Pre-patch backup failed for ${pmKey} (${bErr.message}) — aborting destructive upload`);
      }
    }
  }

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
  console.log(`  [R2 FULL OK] ${slug} -> globe/${pmKey} (${z14Tiles.length} z14 AI tiles, ${(outBody.length / 1024 / 1024).toFixed(2)} MB, ${ver.numTiles} total tiles, ${sec}s)`);
}

async function main() {
  const theme = resolveTheme();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfToken = process.env.CLOUDFLARE_API_TOKEN;
  const r2Key = process.env.R2_DATALAKE_ACCESS_KEY_ID;
  const r2Secret = process.env.R2_DATALAKE_SECRET_ACCESS_KEY;
  if (!accountId || (!WATER_MASK_ONLY && !cfToken) || !r2Key || !r2Secret) {
    throw new Error("Missing Cloudflare / R2 secrets.");
  }

  const cityConcurrency = Math.max(1, Math.min(3, Number(process.env.WAVE_CONCURRENCY || 2)));
  const tileConcurrency = Math.max(1, Math.min(6, Number(process.env.TILE_CONCURRENCY || 4)));
  const limit = Number(process.env.WAVE_LIMIT || 0);
  const filterCities = (process.env.WAVE_CITIES || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const forceCities = process.env.WAVE_FORCE === "1" || filterCities.length > 0;

  const statePath = path.join(ROOT, theme.stateFile);
  const targets = JSON.parse(fs.readFileSync(TARGETS_PATH, "utf8"));
  const state = loadState(statePath, theme.alreadyOnR2);
  const doneSet = new Set(Object.keys(state.completed || {}));

  let queue = forceCities
    ? (filterCities.length > 0 ? filterCities : targets)
    : targets.filter((s) => !doneSet.has(s));
  if (limit > 0) queue = queue.slice(0, limit);

  console.log(`=== ${theme.label} FULL-AREA FLUX.2 -> R2 globe Pipeline ===`);
  console.log(`Completed: ${doneSet.size}/${targets.length} | Queued: ${queue.length} | Cities x Tiles: ${cityConcurrency} x ${tileConcurrency}`);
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
        await processCity(theme, s3, accountId, cfToken, styleBuf, slug, tileConcurrency);
        state.completed[slug] = { status: "ok", mode: "full-area", model: MODEL, r2At: new Date().toISOString() };
        saveState(statePath, state);
        ok++;
      } catch (err) {
        console.error(`  [FAIL] ${slug}: ${err.message}`);
        fail++;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(cityConcurrency, queue.length) }, () => worker()));
  console.log(`\n=== DONE (${theme.suffix}): ok=${ok}, fail=${fail}, total_full=${Object.keys(state.completed).length}/${targets.length} ===`);
  if (fail > 0 && ok === 0) process.exit(1);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
