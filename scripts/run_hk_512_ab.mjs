import fs from "fs";
import path from "path";
import sharp from "sharp";

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (!ACCOUNT_ID || !API_TOKEN) {
  throw new Error("Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN");
}

const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const JOBS_PATH = path.resolve(process.env.JOBS_PATH || "hk_pre1207_test/jobs_16ab.json");
const SAT_ROOT = path.resolve(process.env.SAT_ROOT || "hk_pre1207_test/sat");
const OUT_SIZE = Number(process.env.OUT_SIZE || 512);
const REF_SIZE = Number(process.env.REF_SIZE || 512);
const OUT_ROOT = path.resolve(process.env.OUT_ROOT || `hk_pre1207_test/out_${OUT_SIZE}_ref${REF_SIZE}`);
const MAX_GATE_ATTEMPTS = Number(process.env.MAX_GATE_ATTEMPTS || 3);
const G1_MIN_URBAN = 0.20;
const G1_MIN_FOREST = 0.12;
const FOREST_MAX_GEN_BUILT = 0.18;
const INLAND_MAX_GEN_WATER = 0.05;

const WATER_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile) into the exact Isometric / SimCity 3D pixel-art style of input_image_1: crisp dark outlines, sunlit pixel-art building blocks, clean street grids, compact towers and houses matching the satellite layout, calm sandy-beige roads, green parks, and calm uniform teal-blue open water. Strictly 1:1 square full-bleed map tile, no sky, no horizon, no text.",
};
const WATER_ONLY_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact Isometric / SimCity cel-shaded pixel-art style of input_image_1: crisp dark ink outlines, calm uniform teal-blue open water, and stylized coastal land/shorelines matching ONLY the real land visible in input_image_0.",
};
const LAND_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile) into the exact Isometric / SimCity 3D pixel-art style of input_image_1: crisp dark ink outlines, sunlit pixel-art building blocks, clean street grids, compact towers and houses matching the satellite layout, calm sandy-beige roads, lush green parks, and dense layered emerald forested hills.",
};
const FOREST_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact cel-shaded isometric pixel-art foliage style of input_image_1: crisp dark ink outlines, dense layered dark-green and emerald tree canopies, contoured ridges, shaded wooded valleys, natural rock outcrops, and thin mountain trails.",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function edgeVec(buf) {
  const { data } = await sharp(buf).resize(128, 128, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const out = new Float64Array(126 * 126);
  let idx = 0;
  for (let y = 1; y < 127; y++) {
    for (let x = 1; x < 127; x++) {
      const gx = -data[(y - 1) * 128 + (x - 1)] + data[(y - 1) * 128 + (x + 1)]
        - 2 * data[y * 128 + (x - 1)] + 2 * data[y * 128 + (x + 1)]
        - data[(y + 1) * 128 + (x - 1)] + data[(y + 1) * 128 + (x + 1)];
      const gy = -data[(y - 1) * 128 + (x - 1)] - 2 * data[(y - 1) * 128 + x] - data[(y - 1) * 128 + (x + 1)]
        + data[(y + 1) * 128 + (x - 1)] + 2 * data[(y + 1) * 128 + x] + data[(y + 1) * 128 + (x + 1)];
      out[idx++] = Math.hypot(gx, gy);
    }
  }
  return out;
}

function corr(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return (da && db) ? num / Math.sqrt(da * db) : 0;
}

async function measureLandCover(buf) {
  const { data } = await sharp(buf).resize(128, 128, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let forest = 0, built = 0, water = 0, n = data.length / 3;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    if (b >= r + 14 && g >= r + 10 && l > 75 && l < 210) water++;
    else if (g >= r + 3 && g >= b + 4 && l < 135) forest++;
    else if (l >= 95 && sat < 0.28) built++;
  }
  return { forestFrac: forest / n, builtFrac: built / n, waterFrac: water / n };
}

async function prepInputImage(buf, maxDim, liftDark = false) {
  let img = sharp(buf);
  const meta = await img.metadata();
  if ((meta.width || 0) > maxDim || (meta.height || 0) > maxDim) {
    img = img.resize(maxDim, maxDim, { fit: "inside" });
  }
  const resized = await img.jpeg({ quality: 92 }).toBuffer();
  if (!liftDark) return { buf: resized, lifted: false };
  const s = await sharp(resized).stats();
  const lum = 0.299 * s.channels[0].mean + 0.587 * s.channels[1].mean + 0.114 * s.channels[2].mean;
  if (lum >= 80) return { buf: resized, lifted: false };
  const { data, info } = await sharp(resized).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.round(255 * Math.pow(v / 255, 0.75));
  for (let i = 0; i < data.length; i++) data[i] = lut[data[i]];
  const lifted = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
  return { buf: lifted, lifted: true };
}

async function callFlux4b(prompt, satBuf, satName, styleBuf, styleName) {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([satBuf], { type: "image/jpeg" }), satName);
  form.append("input_image_1", new Blob([styleBuf], { type: "image/jpeg" }), styleName);
  form.append("width", String(OUT_SIZE));
  form.append("height", String(OUT_SIZE));

  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`,
      { method: "POST", headers: { Authorization: `Bearer ${API_TOKEN}` }, body: form }
    );
    if (res.ok) {
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const j = await res.json();
        if (!j?.result?.image) throw new Error("No image in CF AI JSON");
        return Buffer.from(j.result.image, "base64");
      }
      return Buffer.from(await res.arrayBuffer());
    }
    const text = await res.text();
    const isTransient = res.status === 429 || res.status === 408 || text.includes("3040") || text.includes("3046");
    if (isTransient && attempt < 6) {
      await sleep(2500 * attempt);
      continue;
    }
    throw new Error(`CF AI HTTP ${res.status}: ${text.slice(0, 250)}`);
  }
}

const jobs = JSON.parse(fs.readFileSync(JOBS_PATH, "utf8"));
const refCache = new Map();
const refEdgeCache = new Map();
for (const ref of new Set(jobs.map((j) => j.ref))) {
  const rawRef = fs.readFileSync(path.resolve(ref));
  const { buf: rb } = await prepInputImage(rawRef, REF_SIZE, false);
  refCache.set(ref, rb);
  refEdgeCache.set(ref, await edgeVec(rb));
}

fs.mkdirSync(OUT_ROOT, { recursive: true });
let done = 0, passed = 0, failed = 0, totalCalls = 0, idx = 0;
const results = [];
const CONCURRENCY = 4;

async function worker() {
  while (idx < jobs.length) {
    const job = jobs[idx++];
    const outPath = path.join(OUT_ROOT, job.saveAs);
    const styleBuf = refCache.get(job.ref);
    const refE = refEdgeCache.get(job.ref);
    const rawSatBuf = fs.readFileSync(path.resolve(SAT_ROOT, job.satFile));
    const { buf: satBuf, lifted } = await prepInputImage(rawSatBuf, REF_SIZE, true);
    const satE = await edgeVec(rawSatBuf);
    const satCover = await measureLandCover(rawSatBuf);

    const isForest = job.mode === "forest" || (job.mode === "land" && satCover.forestFrac > 0.70 && satCover.builtFrac < 0.05);
    const effectiveMode = isForest ? "forest" : (job.mode || "water");
    const allowWater = effectiveMode === "water" || job.allowWater === true;
    const waterPctNum = parseFloat(String(job.waterPct || "0").replace(/[^0-9.]/g, "")) || 0;
    const isHeavyWater = effectiveMode === "water" && waterPctNum >= 70;
    const g1Min = isForest ? G1_MIN_FOREST : G1_MIN_URBAN;

    let basePrompt;
    if (effectiveMode === "forest") {
      basePrompt = `${FOREST_STYLE_PROMPTS[job.style]} Follow input_image_0 strictly: every dark-green shadowed hillside is dense green forested mountain terrain. Use input_image_1 ONLY for tree linework and green foliage palette. Output one top-down orthographic ${OUT_SIZE}x${OUT_SIZE} full-bleed map tile edge to edge, with no borders, no frames, no text, no sky, and no horizon.`;
    } else if (effectiveMode === "land") {
      const styleBase = allowWater ? WATER_STYLE_PROMPTS[job.style] : LAND_STYLE_PROMPTS[job.style];
      basePrompt = `${styleBase} Follow input_image_0 strictly for geography: keep every road, intersection, park, dense green forested mountain slope, and city block in the exact same position and orientation. Use input_image_1 ONLY for art style, linework, and palette; NEVER copy its layout or landmarks. Output one top-down orthographic ${OUT_SIZE}x${OUT_SIZE} full-bleed map tile edge to edge, with no borders, no frames, no text, no sky, and no horizon.`;
    } else {
      const styleBase = isHeavyWater ? WATER_ONLY_PROMPTS[job.style] : WATER_STYLE_PROMPTS[job.style];
      const bridgeRule = job.bridges === "yes" ? "Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0." : "Keep all open water completely empty and calm.";
      basePrompt = `${styleBase} CRITICAL: ${job.waterPct} of input_image_0 is open water — render EVERY dark sea, bay, and harbor area as calm, empty, flat stylized open water. ${bridgeRule} Use input_image_1 ONLY for colour palette and ink style; NEVER copy its layout or buildings. Strictly 1:1 square ${OUT_SIZE}x${OUT_SIZE} full-bleed map tile, no sky, no horizon, no text.`;
    }

    try {
      let best = null, gateOk = false;
      for (let gTry = 1; gTry <= MAX_GATE_ATTEMPTS; gTry++) {
        const prompt = gTry === 1 ? basePrompt
          : isForest ? `PURE FORESTED HILLS ONLY: Keep the entire frame lush green forested mountain slopes matching input_image_0. ${basePrompt}`
          : isHeavyWater ? `EMPTY OPEN HARBOUR WATER ONLY: Keep all dark sea areas 100% flat empty teal water matching input_image_0; draw land ONLY where input_image_0 shows real land. ${basePrompt}`
          : `STRICT GEOGRAPHY LOCK: Follow input_image_0 ONLY for all roads, city blocks, and green forested hills. ${basePrompt}`;
        totalCalls++;
        const outBuf = await callFlux4b(prompt, satBuf, job.satFile, styleBuf, job.ref);
        const genE = await edgeVec(outBuf);
        const cSat = corr(genE, satE);
        const cRef = corr(genE, refE);
        const genCover = await measureLandCover(outBuf);
        const noFakeCity = isForest ? genCover.builtFrac <= FOREST_MAX_GEN_BUILT : isHeavyWater ? genCover.builtFrac <= satCover.builtFrac + 0.14 : true;
        const noFakeWater = allowWater || genCover.waterFrac <= INLAND_MAX_GEN_WATER;
        const ok = cSat >= g1Min && cSat > cRef && noFakeCity && noFakeWater;
        const score = cSat - Math.max(0, cRef)
          - ((isForest || isHeavyWater) ? Math.max(0, genCover.builtFrac - satCover.builtFrac) * 2 : 0)
          - (!allowWater ? genCover.waterFrac * 3 : 0);
        if (!best || score > best.score) best = { outBuf, cSat, cRef, ok, attempt: gTry, score };
        if (ok) { gateOk = true; break; }
      }
      fs.writeFileSync(outPath, best.outBuf);
      done++;
      if (gateOk) passed++;
      results.push({ tileId: job.tileId, mode: effectiveMode, attempt: best.attempt, cSat: +best.cSat.toFixed(4), cRef: +best.cRef.toFixed(4), gateOk });
      console.log(`[${done}/${jobs.length}] ${job.saveAs} mode=${effectiveMode} try=${best.attempt} sat=${best.cSat.toFixed(3)} ref=${best.cRef.toFixed(3)} ${gateOk ? "PASS" : "FAIL"}${lifted ? " (lifted)" : ""}`);
    } catch (err) {
      failed++;
      console.error(`[FAIL] ${job.saveAs}: ${err.message}`);
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
const inTilesPerCall = REF_SIZE <= 512 ? 2 : 6;
const outTilesPerCall = OUT_SIZE <= 512 ? 1 : 4;
const estCostUsd = +(totalCalls * (inTilesPerCall * 0.000059 + outTilesPerCall * 0.000287)).toFixed(4);
const summary = { model: MODEL, outSize: OUT_SIZE, refSize: REF_SIZE, total: jobs.length, done, passed, failed, passRate: +(passed / Math.max(1, done)).toFixed(3), totalCalls, avgCallsPerTile: +(totalCalls / Math.max(1, done)).toFixed(2), estCostUsd, results };
fs.writeFileSync(path.join(OUT_ROOT, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, results: undefined }, null, 2));
if (failed > 0) process.exit(1);
