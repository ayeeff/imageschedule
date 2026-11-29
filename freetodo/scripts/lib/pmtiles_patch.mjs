/**
 * scripts/lib/pmtiles_patch.mjs
 *
 * Extracts a 1024x1024 real-world satellite reference tile for z14/(x14, y14)
 * and patches a newly rendered 1024x1024 AI tile (z14-z16 + transparent-bg z12-z13 parents)
 * directly into globe/data/<slug>-2d/<slug>-<style>.pmtiles in R2.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { GetObjectCommand, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { FileSource, PMTiles, tileIdToZxy } from "pmtiles";
import { verifyPmtilesV3, writePmtilesV3 } from "../../../scripts/lib/pmtiles_v3_writer.mjs";

export async function streamToBuffer(body) {
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks);
}

export function lngLatToTile(lng, lat, z) {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return { x, y };
}

function tile2lon(x, z) { return (x / 2 ** z) * 360 - 180; }
function tile2lat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

export async function loadR2Pmtiles(s3, key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: "globe", Key: key }));
    const obj = await s3.send(new GetObjectCommand({ Bucket: "globe", Key: key }));
    const buf = await streamToBuffer(obj.Body);
    const pm = new PMTiles(new FileSource(new Blob([buf])));
    await pm.getHeader();
    return pm;
  } catch {
    return null;
  }
}

export async function buildSatRefTile(satPm, x14, y14) {
  if (satPm) {
    const comps = [];
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const r15 = await satPm.getZxy(15, x14 * 2 + dx, y14 * 2 + dy);
        if (r15 && r15.data) {
          comps.push({
            input: await sharp(Buffer.from(r15.data)).resize(512, 512, { fit: "fill" }).toBuffer(),
            left: dx * 512,
            top: dy * 512,
          });
        }
      }
    }
    if (comps.length === 4) {
      return await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 220, g: 213, b: 194, alpha: 1 } } })
        .composite(comps)
        .jpeg({ quality: 92 })
        .toBuffer();
    }
    const r14 = await satPm.getZxy(14, x14, y14);
    if (r14 && r14.data) {
      return await sharp(Buffer.from(r14.data)).resize(1024, 1024, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
    }
  }
  // Fallback: Esri World Imagery z14 tile
  const url = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/14/${y14}/${x14}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch satellite ref for 14/${x14}/${y14} (HTTP ${res.status})`);
  const ab = await res.arrayBuffer();
  return await sharp(Buffer.from(ab)).resize(1024, 1024, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
}

export async function patchTileIntoPmtiles(s3, slug, style, x14, y14, imgBuf) {
  const key = `data/${slug}-2d/${slug}-${style}.pmtiles`;
  const pm = await loadR2Pmtiles(s3, key);
  if (!pm) {
    console.warn(`  [SKIP PMTILES] ${key} not found in R2 globe`);
    return null;
  }
  const h = await pm.getHeader();
  const meta = (await pm.getMetadata()) || {};

  // Enumerate ALL existing tiles via root + leaf directories
  const tileMap = new Map();
  const root = await pm.cache.getDirectory(pm.source, h.rootDirectoryOffset, h.rootDirectoryLength, h);
  for (const e of root) {
    const entries = e.runLength === 0
      ? await pm.cache.getDirectory(pm.source, h.leafDirectoryOffset + e.offset, e.length, h)
      : [e];
    for (const le of entries) {
      if (le.runLength === 0) continue;
      for (let i = 0; i < le.runLength; i++) {
        const [z, x, y] = tileIdToZxy(le.tileId + i);
        const res = await pm.getZxy(z, x, y);
        if (res && res.data) tileMap.set(`${z}/${x}/${y}`, { z, x, y, data: Buffer.from(res.data) });
      }
    }
  }

  // Slice newly rendered 1024x1024 tile into z14..h.maxZoom (up to z16)
  const { data: raw } = await sharp(imgBuf).resize(1024, 1024, { fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const maxOffset = Math.min(2, Math.max(0, h.maxZoom - 14));
  for (let offset = 0; offset <= maxOffset; offset++) {
    const z = 14 + offset;
    const n = 2 ** offset;
    const sw = 1024 / n;
    for (let ty = 0; ty < n; ty++) {
      for (let tx = 0; tx < n; tx++) {
        const zx = x14 * n + tx;
        const zy = y14 * n + ty;
        const tileBuf = await sharp(raw, { raw: { width: 1024, height: 1024, channels: 4 } })
          .extract({ left: tx * sw, top: ty * sw, width: sw, height: sw })
          .resize(512, 512)
          .webp({ quality: 88 })
          .toBuffer();
        tileMap.set(`${z}/${zx}/${zy}`, { z, x: zx, y: zy, data: tileBuf });
      }
    }
  }

  // Downsample z13 & z12 parents with transparent background for empty siblings
  const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
  for (const [childZ, parentZ] of [[14, 13], [13, 12]]) {
    if (parentZ < h.minZoom) continue;
    const div = 2 ** (14 - parentZ);
    const px = Math.floor(x14 / div);
    const py = Math.floor(y14 / div);
    const comps = [];
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const ch = tileMap.get(`${childZ}/${px * 2 + dx}/${py * 2 + dy}`);
        if (ch) comps.push({ input: await sharp(ch.data).resize(256, 256).toBuffer(), left: dx * 256, top: dy * 256 });
      }
    }
    if (comps.length > 0) {
      const outBuf = await sharp({ create: { width: 512, height: 512, channels: 4, background: transparent } })
        .composite(comps)
        .webp({ quality: 88 })
        .toBuffer();
      tileMap.set(`${parentZ}/${px}/${py}`, { z: parentZ, x: px, y: py, data: outBuf });
    }
  }

  let minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
  for (const t of tileMap.values()) {
    if (t.z === 14) {
      if (t.x < minX) minX = t.x;
      if (t.x > maxX) maxX = t.x;
      if (t.y < minY) minY = t.y;
      if (t.y > maxY) maxY = t.y;
    }
  }
  const newBounds = [tile2lon(minX, 14), tile2lat(maxY + 1, 14), tile2lon(maxX + 1, 14), tile2lat(minY, 14)];

  const tmpOut = path.join(os.tmpdir(), `freetodo-${slug}-${style}.pmtiles`);
  writePmtilesV3(tmpOut, [...tileMap.values()], {
    minZoom: h.minZoom,
    maxZoom: h.maxZoom,
    bounds: newBounds,
    center: [h.centerLon, h.centerLat],
    centerZoom: h.centerZoom,
    tileType: 4,
    metadata: meta,
  });

  const ver = await verifyPmtilesV3(tmpOut, { z: 14, x: x14, y: y14 });
  const body = fs.readFileSync(tmpOut);
  await s3.send(new PutObjectCommand({
    Bucket: "globe",
    Key: key,
    Body: body,
    ContentType: "application/octet-stream",
    CacheControl: "public, max-age=604800, s-maxage=604800, stale-while-revalidate=86400",
  }));
  fs.rmSync(tmpOut, { force: true });
  return { key, sizeMb: (body.length / 1024 / 1024).toFixed(2), numTiles: ver.numTiles };
}
