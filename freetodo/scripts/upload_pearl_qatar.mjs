#!/usr/bin/env node
/**
 * freetodo/scripts/upload_pearl_qatar.mjs
 *
 * Normalizes, uploads, and patches the 5 Gemini-rendered Pearl-Qatar images
 * to Cloudflare R2 (suburb-ai/ and 5 PMTiles layers) and GitHub repos.
 */

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { patchTileIntoPmtiles } from "./lib/pmtiles_patch.mjs";

const ACCOUNT_ID = "5d469620e5b9363beae1cb2e4e290aee";
const R2_KEY = "21a0eed9de7f52a9acab66e4f322329e";
const R2_SECRET = "83e45a7f72dbb46027c65dfa769725fa7476ffeec582eeb3a762e82ffea4e92d";

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: R2_KEY, secretAccessKey: R2_SECRET },
});

const SRC_DIR = "D:/github/geo/site/todo/imgtodo/the-pearl-qatar";
const CITY = "doha";
const SUBURB_SLUG = "the-pearl-qatar";
const X14 = 10538;
const Y14 = 6997;

const STYLE_MAPPING = [
  { file: "iso.jpg", style: "isometric" },
  { file: "studio.jpg", style: "studioghibli" },
  { file: "night.jpg", style: "cyberpunk" },
  { file: "sino.jpg", style: "sinosphere" },
  { file: "rain.jpg", style: "rainforest" },
];

const IMGSCHED_DIR = "D:/github/imageschedule/freetodo/renders/doha";
const FREETODO_DIR = "D:/github/freetodoimage/renders/doha";
fs.mkdirSync(IMGSCHED_DIR, { recursive: true });
fs.mkdirSync(FREETODO_DIR, { recursive: true });

async function main() {
  console.log(`=== Processing & Uploading The Pearl-Qatar (Doha) z14/${X14}/${Y14} ===\n`);

  for (const item of STYLE_MAPPING) {
    const srcPath = path.join(SRC_DIR, item.file);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Source file missing: ${srcPath}`);
    }
    const fileName = `${SUBURB_SLUG}-z14-${X14}-${Y14}-${item.style}.jpg`;
    console.log(`Processing [${item.style}] from ${item.file}...`);

    // 1. Normalize to crisp 1024x1024 JPEG
    const buf = await sharp(srcPath)
      .resize(1024, 1024, { fit: "fill" })
      .jpeg({ quality: 92 })
      .toBuffer();

    // 2. Save locally to both repos
    const imgSchedDest = path.join(IMGSCHED_DIR, fileName);
    const freeTodoDest = path.join(FREETODO_DIR, fileName);
    fs.writeFileSync(imgSchedDest, buf);
    fs.writeFileSync(freeTodoDest, buf);
    console.log(`  -> Saved locally: ${imgSchedDest} (${(buf.length / 1024).toFixed(1)} KB)`);

    // 3. Upload raw image to R2 globe/data/doha-2d/suburb-ai/
    const r2Key = `data/${CITY}-2d/suburb-ai/${fileName}`;
    await s3.send(new PutObjectCommand({
      Bucket: "globe",
      Key: r2Key,
      Body: buf,
      ContentType: "image/jpeg",
      CacheControl: "public, max-age=604800, stale-while-revalidate=86400",
    }));
    console.log(`  -> Uploaded to R2: ${r2Key}`);

    // 4. Patch directly into R2 PMTiles
    console.log(`  -> Patching into R2 globe/data/${CITY}-2d/${CITY}-${item.style}.pmtiles...`);
    const patched = await patchTileIntoPmtiles(s3, CITY, item.style, X14, Y14, buf);
    if (patched) {
      console.log(`     [OK PMTILES] ${patched.sizeMb} MB (${patched.numTiles} tiles)\n`);
    } else {
      console.warn(`     [WARN] PMTiles patch skipped for ${item.style}\n`);
    }
  }

  // 5. Update imgtodo.md in all locations
  const TODO_PATHS = [
    "D:/github/imageschedule/freetodo/imgtodo.md",
    "D:/github/freetodoimage/imgtodo.md",
    "D:/github/geo/site/todo/imgtodo.md",
  ];

  const today = new Date().toISOString().slice(0, 10);
  const styles = ["isometric", "studioghibli", "cyberpunk", "sinosphere", "rainforest"];

  for (const todoPath of TODO_PATHS) {
    if (!fs.existsSync(todoPath)) continue;
    let content = fs.readFileSync(todoPath, "utf8");
    const isFreeTodoRepo = todoPath.includes("freetodoimage");
    const repoBase = isFreeTodoRepo
      ? "https://github.com/ayeeff/freetodoimage/blob/main/renders/doha"
      : "https://github.com/ayeeff/imageschedule/blob/main/freetodo/renders/doha";

    const ghLinks = styles
      .map(s => `[${s}](${repoBase}/${SUBURB_SLUG}-z14-${X14}-${Y14}-${s}.jpg)`)
      .join(" · ");

    const targetPattern = /- \[ \] The Pearl-Qatar \(`25\.3712,\s*51\.5515`\)/;
    const replacement = `- [x] The Pearl-Qatar (\`25.3712, 51.5515\`) *(z14/${X14}/${Y14}, ${today})* — ${ghLinks}`;

    if (targetPattern.test(content)) {
      content = content.replace(targetPattern, replacement);
      fs.writeFileSync(todoPath, content);
      console.log(`Updated [x] The Pearl-Qatar in: ${todoPath}`);
    } else {
      console.log(`Pattern already checked or not found in: ${todoPath}`);
    }
  }

  console.log("\n[SUCCESS] All 5 Pearl-Qatar images processed, uploaded to R2, patched into PMTiles, and imgtodo.md updated!");
}

main().catch(err => {
  console.error("Fatal error:", err);
  process.exit(1);
});
