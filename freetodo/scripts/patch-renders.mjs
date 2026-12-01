#!/usr/bin/env node
/**
 * freetodo/scripts/patch-renders.mjs
 *
 * Dispatches regional metro_* GitHub Actions (`patch-ai-pmtiles.yml`) to patch
 * already-rendered AI tiles into per-city artstyle PMTiles in R2.
 * Pass `--local` only if you intentionally want to run PMTiles repacking locally.
 *
 * Usage:
 *   bun freetodo/scripts/patch-renders.mjs [--styles isometric,sinosphere] [--city melbourne] [--force] [--dry-run] [--local]
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { S3Client } from "@aws-sdk/client-s3";
import { cityToMetroRepo } from "./lib/metro_region.mjs";
import { patchTileIntoPmtiles } from "./lib/pmtiles_patch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const RENDERS = path.join(REPO, "freetodo", "renders");
const ENV_FILE = "D:/github/geo/site/.env";

const args = process.argv.slice(2);
const getFlag = (name, def = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true) : def;
};
const DRY = args.includes("--dry-run");
const LOCAL = args.includes("--local");
const FORCE = args.includes("--force");
const stylesArg = String(getFlag("styles", "all"));
const onlyCity = getFlag("city", null);
const styles = stylesArg === "all"
  ? ["isometric", "studioghibli", "cyberpunk", "sinosphere", "rainforest"]
  : stylesArg.split(",").map((s) => s.trim()).filter(Boolean).map((s) => (s === "sinophere" ? "sinosphere" : s));

const cities = onlyCity
  ? [String(onlyCity).toLowerCase()]
  : fs.readdirSync(RENDERS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name.toLowerCase());

if (!LOCAL) {
  const byRepo = new Map();
  for (const city of cities) {
    const repo = cityToMetroRepo(city);
    if (!repo) { console.warn(`[WARN] No metro_* repo found for city=${city}`); continue; }
    if (!byRepo.has(repo)) byRepo.set(repo, []);
    byRepo.get(repo).push(city);
  }
  const styleInput = styles.length === 5 ? "all" : styles.join(",");
  for (const [repo, repoCities] of byRepo) {
    const ghArgs = ["workflow", "run", "patch-ai-pmtiles.yml", "--repo", repo, "-f", `cities=${repoCities.join(",")}`, "-f", `styles=${styleInput}`, "-f", `force=${FORCE}`];
    if (DRY) {
      console.log(`[dry] gh ${ghArgs.join(" ")}`);
    } else {
      execFileSync("gh", ghArgs, { stdio: "inherit" });
      console.log(`[OK GH ACTION] Dispatched ${repo} for cities=${repoCities.join(",")} styles=${styleInput}`);
    }
  }
  process.exit(0);
}

const env = Object.fromEntries(
  fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim()]; }),
);
const s3 = DRY ? null : new S3Client({
  region: "auto",
  endpoint: `https://${env.R2_DATALAKE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: env.R2_DATALAKE_ACCESS_KEY_ID, secretAccessKey: env.R2_DATALAKE_SECRET_ACCESS_KEY },
});

const NAME_RE = /^(.*)-z14-(\d+)-(\d+)-([a-z]+)\.jpg$/i;
for (const city of cities) {
  for (const style of styles) {
    const dir = path.join(RENDERS, city);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).sort()) {
      const m = f.match(NAME_RE);
      if (!m || m[4].toLowerCase() !== style) continue;
      if (DRY) { console.log(`[dry] ${city}/${style} ${f}`); continue; }
      const buf = await sharp(fs.readFileSync(path.join(dir, f))).resize(1024, 1024, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
      const patched = await patchTileIntoPmtiles(s3, city, style, Number(m[2]), Number(m[3]), buf);
      console.log(patched ? `[OK] ${patched.key} ${patched.sizeMb}MB (${patched.numTiles} tiles)` : `[SKIP] ${city}/${style}`);
    }
  }
}
