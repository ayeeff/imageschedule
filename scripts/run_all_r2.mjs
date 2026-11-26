/**
 * scripts/run_all_r2.mjs
 *
 * Full-speed Cloudflare Workers AI (@cf/black-forest-labs/flux-2-klein-9b) -> Cloudflare R2 pipeline:
 *  1. For each remaining city in targets.json (no 5-city limit — runs all cities with concurrency):
 *  2. Generates 4 high-res 1024x1024 Studio Ghibli quadrants (reusing any already in artwork/<slug>/).
 *  3. Saves raw AI quadrants to R2: globe/data/<slug>-2d/studioghibli-ai/<slug>-ai-<qx>-<qy>.jpg
 *  4. Downloads globe/data/<slug>-2d/<slug>-studioghibli.pmtiles from R2.
 *  5. Seam-blends the 2048x2048 mosaic with sharp, slices z14/z15/z16 tiles, refreshes z13/z12 parents,
 *     verifies PMTiles v3, and uploads directly back to globe/data/<slug>-2d/<slug>-studioghibli.pmtiles.
 *  6. Records completion in state/r2-patched.json (only tiny JSON committed to GitHub — zero binary bloat!).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { FileSource, PMTiles } from "pmtiles";
import { verifyPmtilesV3, writePmtilesV3 } from "./lib/pmtiles_v3_writer.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const TARGETS_PATH = path.join(ROOT, "targets.json");
const STATE_PATH = path.join(ROOT, "state", "r2-patched.json");
const STYLE_REF_PATH = path.join(ROOT, "ghibli_ref.jpg");
const REFS_DIR = path.join(ROOT, "refs");
const ARTWORK_DIR = path.join(ROOT, "artwork");
const TMP_DIR = path.join(os.tmpdir(), "studioghibli-r2");

const MODEL = process.env.CF_AI_MODEL || "@cf/black-forest-labs/flux-2-klein-9b";
const FALLBACK_MODEL = "@cf/black-forest-labs/flux-2-dev";
const QUAD_NAMES = { "0,0": "NW", "1,0": "NE", "0,1": "SW", "1,1": "SE" };
const ALREADY_ON_R2 = ["tokyo", "melbourne", "doha", "beijing", "hongkong"];

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    const completed = {};
    for (const s of ALREADY_ON_R2) completed[s] = { status: "ok", source: "initial" };
    return { updatedAt: "", completed };
  }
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

async function callCfAiModel(accountId, token, model, prompt, refBuf, styleBuf, slug, qx, qy) {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([refBuf], { type: "image/jpeg" }), `${slug}-ref-${qx}-${qy}.jpg`);
  form.append("input_image_1", new Blob([styleBuf], { type: "image/jpeg" }), "ghibli_ref.jpg");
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

async function generateQuadrant(accountId, token, styleBuf, slug, qx, qy) {
  // Reuse already-generated quadrant from repo artwork/ if present (e.g. berlin..shanghai)
  const localArt = path.join(ARTWORK_DIR, slug, `${slug}-ai-${qx}-${qy}.jpg`);
  if (fs.existsSync(localArt)) return fs.readFileSync(localArt);

  const refPath = path.join(REFS_DIR, slug, `${slug}-ref-${qx}-${qy}.jpg`);
  if (!fs.existsSync(refPath)) throw new Error(`Missing ref image: ${refPath}`);
  const refBuf = fs.readFileSync(refPath);
  const prompt = buildPrompt(slug, qx, qy);

  try {
    return await callCfAiModel(accountId, token, MODEL, prompt, refBuf, styleBuf, slug, qx, qy);
  } catch (err) {
    const msg = String(err?.message || "");
    // Auto-retry once with FLUX.2 Dev fallback on Cloudflare code 3030 false-positive or 5xx
    if (msg.includes("3030") || err.status >= 500) {
      const safePrompt =
        `Hand-painted architectural isometric map illustration of ${slug} in soft Studio Ghibli watercolor and cel-shaded style matching image 1, preserving the exact streets, parks, rivers, and buildings of image 0. Calm sandy roads, mint-teal water, cream buildings, green trees, no text, no borders.`;
      console.warn(`  [RETRY -> ${FALLBACK_MODEL}] ${slug} (${qx},${qy}) after: ${msg.slice(0, 120)}`);
      return await callCfAiModel(accountId, token, FALLBACK_MODEL, safePrompt, refBuf, styleBuf, slug, qx, qy);
    }
    throw err;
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

async function stitchAndBlendMosaic(quads) {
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
    create: { width: M, height: M, channels: 4, background: { r: 214, g: 182, b: 139, alpha: 1 } },
  })
    .composite(composites)
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Smooth 24px cross-fade seam blend across internal quadrant boundaries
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

async function downsampleParent(tileMap, childZ, parentZ, px, py) {
  const composites = [];
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const ch = tileMap.get(`${childZ}/${px * 2 + dx}/${py * 2 + dy}`);
      if (ch) {
        composites.push({
          input: await sharp(ch.data).resize(256, 256).toBuffer(),
          left: dx * 256,
          top: dy * 256,
        });
      }
    }
  }
  if (composites.length === 0) return;
  const outBuf = await sharp({
    create: { width: 512, height: 512, channels: 4, background: { r: 214, g: 182, b: 139, alpha: 1 } },
  })
    .composite(composites)
    .webp({ quality: 88 })
    .toBuffer();
  tileMap.set(`${parentZ}/${px}/${py}`, { z: parentZ, x: px, y: py, data: outBuf });
}

async function processCity(s3, accountId, cfToken, styleBuf, slug) {
  const t0 = Date.now();
  // 1. Generate 4 quadrants (2x2)
  const quads = [];
  for (const dy of [0, 1]) {
    for (const dx of [0, 1]) {
      const buf = await generateQuadrant(accountId, cfToken, styleBuf, slug, dx, dy);
      quads.push({ dx, dy, buf });
      // Save raw AI quadrant directly to R2 globe/data/<slug>-2d/studioghibli-ai/
      await s3.send(
        new PutObjectCommand({
          Bucket: "globe",
          Key: `data/${slug}-2d/studioghibli-ai/${slug}-ai-${dx}-${dy}.jpg`,
          Body: buf,
          ContentType: "image/jpeg",
          CacheControl: "public, max-age=604800",
        }),
      );
    }
  }

  // 2. Download existing <slug>-studioghibli.pmtiles from R2 globe
  const pmKey = `data/${slug}-2d/${slug}-studioghibli.pmtiles`;
  const obj = await s3.send(new GetObjectCommand({ Bucket: "globe", Key: pmKey }));
  const pmBuf = await streamToBuffer(obj.Body);
  const pm = new PMTiles(new FileSource(new Blob([pmBuf])));
  const h = await pm.getHeader();
  const meta = (await pm.getMetadata()) || {};
  const tileMap = await enumerateAllTiles(pm, h);

  // 3. Seam-blend 2048x2048 mosaic and slice into z14/z15/z16
  const n14 = 2 ** 14;
  const x14 = Math.floor(((h.centerLon + 180) / 360) * n14);
  const rad = (h.centerLat * Math.PI) / 180;
  const y14 = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n14);

  const mosaic = await stitchAndBlendMosaic(quads);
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

  // 4. Refresh z13 and z12 parent tiles
  const x13 = Math.floor(x14 / 2), y13 = Math.floor(y14 / 2);
  await downsampleParent(tileMap, 14, 13, x13, y13);
  await downsampleParent(tileMap, 13, 12, Math.floor(x13 / 2), Math.floor(y13 / 2));

  // 5. Write, verify PMTiles v3, and upload back to R2 globe/data/<slug>-2d/<slug>-studioghibli.pmtiles
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const tmpOut = path.join(TMP_DIR, `${slug}-studioghibli.pmtiles`);
  writePmtilesV3(tmpOut, [...tileMap.values()], {
    minZoom: h.minZoom,
    maxZoom: h.maxZoom,
    bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat],
    center: [h.centerLon, h.centerLat],
    centerZoom: h.centerZoom,
    tileType: 4,
    metadata: { ...meta, name: `${slug} Studio Ghibli 3D Pixel Art (FLUX.2 AI Core)` },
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
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfToken = process.env.CLOUDFLARE_API_TOKEN;
  const r2Key = process.env.R2_DATALAKE_ACCESS_KEY_ID;
  const r2Secret = process.env.R2_DATALAKE_SECRET_ACCESS_KEY;
  if (!accountId || !cfToken || !r2Key || !r2Secret) {
    throw new Error("Missing required secrets: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, R2_DATALAKE_ACCESS_KEY_ID, R2_DATALAKE_SECRET_ACCESS_KEY");
  }

  const concurrency = Math.max(1, Math.min(4, Number(process.env.WAVE_CONCURRENCY || 3)));
  const limit = Number(process.env.WAVE_LIMIT || 0); // 0 = ALL remaining cities!
  const filterCities = (process.env.WAVE_CITIES || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

  const targets = JSON.parse(fs.readFileSync(TARGETS_PATH, "utf8"));
  const state = loadState();
  const doneSet = new Set(Object.keys(state.completed || {}));

  let queue = (filterCities.length > 0 ? filterCities : targets).filter((s) => !doneSet.has(s));
  if (limit > 0) queue = queue.slice(0, limit);

  console.log(`=== Studio Ghibli FLUX.2 -> R2 globe Direct Pipeline ===`);
  console.log(`Completed: ${doneSet.size}/${targets.length} | Queued now: ${queue.length} | Concurrency: ${concurrency}`);
  if (queue.length === 0) return;

  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: r2Key, secretAccessKey: r2Secret },
  });
  const styleBuf = fs.readFileSync(STYLE_REF_PATH);

  let ok = 0, fail = 0;
  async function worker() {
    while (queue.length > 0) {
      const slug = queue.shift();
      try {
        await processCity(s3, accountId, cfToken, styleBuf, slug);
        state.completed[slug] = { status: "ok", model: MODEL, r2At: new Date().toISOString() };
        saveState(state);
        ok++;
      } catch (err) {
        console.error(`  [FAIL] ${slug}: ${err.message}`);
        fail++;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
  console.log(`\n=== DONE: ok=${ok}, fail=${fail}, total_r2=${Object.keys(state.completed).length}/${targets.length} ===`);
  if (fail > 0 && ok === 0) process.exit(1);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
