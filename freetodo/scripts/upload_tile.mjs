#!/usr/bin/env node
/**
 * Upload one hand-rendered tile: GitHub renders dirs + R2 suburb-ai/ + patch into one style's PMTiles.
 *
 * Usage: bun freetodo/scripts/upload_tile.mjs <city> <suburbSlug> <x14> <y14> <style> <imagePath>
 * R2 credentials are read from D:/github/geo/site/.env (R2_DATALAKE_*), never hardcoded.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { patchTileIntoPmtiles } from "./lib/pmtiles_patch.mjs";

const [city, slug, x14s, y14s, style, imagePath] = process.argv.slice(2);
if (!imagePath) {
  console.error("Usage: upload_tile.mjs <city> <suburbSlug> <x14> <y14> <style> <imagePath>");
  process.exit(1);
}
const x14 = Number(x14s), y14 = Number(y14s);

const env = Object.fromEntries(
  fs.readFileSync("D:/github/geo/site/.env", "utf8").split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim()]; })
);
const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${env.R2_DATALAKE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: env.R2_DATALAKE_ACCESS_KEY_ID, secretAccessKey: env.R2_DATALAKE_SECRET_ACCESS_KEY },
});

const fileName = `${slug}-z14-${x14}-${y14}-${style}.jpg`;
const buf = await sharp(imagePath).resize(1024, 1024, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();

for (const dir of [`D:/github/imageschedule/freetodo/renders/${city}`, `D:/github/freetodoimage/renders/${city}`]) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, fileName), buf);
}
const key = `data/${city}-2d/suburb-ai/${fileName}`;
await s3.send(new PutObjectCommand({
  Bucket: "globe", Key: key, Body: buf, ContentType: "image/jpeg",
  CacheControl: "public, max-age=604800, stale-while-revalidate=86400",
}));
console.log(`Uploaded R2 ${key}`);
const patched = await patchTileIntoPmtiles(s3, city, style, x14, y14, buf);
console.log(patched ? `[OK PMTILES] ${patched.key} ${patched.sizeMb} MB (${patched.numTiles} tiles)` : "[WARN] PMTiles patch skipped");
