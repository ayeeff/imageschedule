#!/usr/bin/env node
/**
 * freetodo/scripts/extract_ref_tile.mjs
 *
 * Extracts a 1024x1024 satellite reference image for any suburb or coordinate
 * so you can upload it directly to Gemini along with a style reference image.
 *
 * Usage:
 *   node freetodo/scripts/extract_ref_tile.mjs <lat> <lon> [style]
 *   node freetodo/scripts/extract_ref_tile.mjs <city> "<suburb name>" [style]
 *
 * Examples:
 *   node freetodo/scripts/extract_ref_tile.mjs -37.8141 145.1184 isometric
 *   node freetodo/scripts/extract_ref_tile.mjs melbourne "Box Hill Central" studioghibli
 */

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { lngLatToTile } from "./lib/pmtiles_patch.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const TODO_FILE = path.resolve(import.meta.dirname, "../imgtodo.md");

const STYLES = {
  isometric: { file: "isometric_ref.jpg", name: "SimCity 2000/3000 Daylight 3D Pixel Art" },
  studioghibli: { file: "ghibli_ref.jpg", name: "Studio Ghibli Cel-Shaded 3D Architectural Art" },
  cyberpunk: { file: "cyber_ref.jpg", name: "Cyberpunk Night City Neon 3D Pixel Art" },
  sinosphere: { file: "sinosphere_ref.jpg", name: "East Asian Pagoda & Lantern 3D Pixel Art" },
  rainforest: { file: "rainforest_ref.jpg", name: "Solarpunk Tropical Overgrown 3D Pixel Art" },
};

async function fetchSatTile(x14, y14) {
  // Composite four z15 sub-tiles for crisp 1024x1024 resolution
  const comps = [];
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const z15 = 15;
      const x15 = x14 * 2 + dx;
      const y15 = y14 * 2 + dy;
      const url = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z15}/${y15}/${x15}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
      const buf = Buffer.from(await res.arrayBuffer());
      comps.push({
        input: await sharp(buf).resize(512, 512, { fit: "fill" }).toBuffer(),
        left: dx * 512,
        top: dy * 512,
      });
    }
  }
  return await sharp({
    create: { width: 1024, height: 1024, channels: 4, background: { r: 220, g: 213, b: 194, alpha: 1 } },
  })
    .composite(comps)
    .jpeg({ quality: 95 })
    .toBuffer();
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log("Usage: node extract_ref_tile.mjs <lat> <lon> [style]");
    console.log("       node extract_ref_tile.mjs <city> \"<suburb>\" [style]");
    process.exit(1);
  }

  let lat, lon, suburbName = "Custom Suburb", citySlug = "city", styleKey = "isometric";

  if (!isNaN(parseFloat(args[0])) && !isNaN(parseFloat(args[1]))) {
    lat = parseFloat(args[0]);
    lon = parseFloat(args[1]);
    if (args[2]) styleKey = args[2].toLowerCase();
  } else {
    citySlug = args[0].toLowerCase();
    suburbName = args[1];
    if (args[2]) styleKey = args[2].toLowerCase();

    // Look up coordinates in imgtodo.md
    if (fs.existsSync(TODO_FILE)) {
      const text = fs.readFileSync(TODO_FILE, "utf8");
      const lines = text.split("\n");
      let activeCity = null;
      for (const line of lines) {
        const mCity = line.match(/^\s*-\s+\*\*([a-z0-9-]+)\*\*/);
        if (mCity) activeCity = mCity[1].toLowerCase();
        if (activeCity === citySlug) {
          const itemMatch = line.match(/^(\s*-\s+\[[ x]\]\s+)(.+?)\s+\(`(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)`\)/);
          if (itemMatch && itemMatch[2].toLowerCase().includes(suburbName.toLowerCase())) {
            suburbName = itemMatch[2].trim();
            lat = parseFloat(itemMatch[3]);
            lon = parseFloat(itemMatch[4]);
            break;
          }
        }
      }
    }
    if (!lat || !lon) {
      console.error(`Could not find suburb "${suburbName}" in city "${citySlug}". Please provide lat/lon directly.`);
      process.exit(1);
    }
  }

  const { x: x14, y: y14 } = lngLatToTile(lon, lat, 14);
  console.log(`\nTarget: ${suburbName} (${citySlug})`);
  console.log(`Coordinates: ${lat}, ${lon}`);
  console.log(`Web Mercator Tile: z14 / x=${x14} / y=${y14}`);

  console.log(`Downloading satellite imagery tile (1024x1024)...`);
  const satBuf = await fetchSatTile(x14, y14);

  const outDir = path.resolve(process.cwd(), "extracted_tiles");
  fs.mkdirSync(outDir, { recursive: true });

  const satFile = path.join(outDir, `${citySlug}-${x14}-${y14}-satellite-ref.jpg`);
  fs.writeFileSync(satFile, satBuf);
  console.log(`Saved satellite ref: ${satFile} (1024x1024)`);

  const chosenStyle = STYLES[styleKey] || STYLES.isometric;
  const styleSource = path.join(ROOT, chosenStyle.file);
  const styleDest = path.join(outDir, chosenStyle.file);
  if (fs.existsSync(styleSource)) {
    fs.copyFileSync(styleSource, styleDest);
    console.log(`Copied style ref:     ${styleDest}`);
  }

  console.log(`\n================ GEMINI PROMPT (COPY & PASTE) ================\n`);
  console.log(`Aspect Ratio: 1:1 (Square)
Resolution: 1024x1024 pixels

Prompt:
Transform Image 1 (the aerial satellite map tile of ${suburbName}, ${citySlug}) into the exact crisp ${chosenStyle.name} architectural illustration style and color palette of Image 2.

Keep every road, intersection, coastline, river, railway, park, and city block in the exact same spatial position and orientation as Image 1 so adjacent map tiles stitch together seamlessly.

Render crisp, distinct 3D isometric buildings with clean architectural outlines, detailed facades, roofs, and sunlit streets.
CRITICAL: Preserve all open ocean, bay, harbor, lake, and river water areas strictly as calm empty stylized water matching the palette — NEVER draw buildings, skyscrapers, or city blocks on water.

Full-bleed edge-to-edge orthographic isometric map tile. Strictly 1:1 square ratio (1024x1024). No outer borders, no white margins, no text labels, no sky or horizon.
`);
}

main().catch(console.error);
