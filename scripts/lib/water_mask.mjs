/**
 * scripts/lib/water_mask.mjs
 *
 * Ground-truth OSM/Protomaps vector water mask + seamless theme-matched
 * isometric pixel-art water renderer for FLUX.2 AI city tiles.
 *
 * Zero external dependencies beyond Node built-ins + sharp (already in package.json).
 */

import zlib from "node:zlib";
import sharp from "sharp";

// Theme-matched water palettes (deep, mid, shallow shoreline, wave highlight)
export const WATER_PALETTES = {
  isometric: {
    deep: [42, 118, 146],
    mid: [58, 144, 170],
    shallow: [88, 174, 194],
    ripple: [126, 202, 218],
    foam: [188, 228, 236],
  },
  studioghibli: {
    deep: [58, 148, 136],
    mid: [77, 179, 162],
    shallow: [110, 200, 184],
    ripple: [148, 220, 206],
    foam: [204, 240, 230],
  },
  cyberpunk: {
    deep: [22, 46, 62],
    mid: [33, 68, 88],
    shallow: [48, 96, 118],
    ripple: [64, 142, 168],
    foam: [78, 188, 210],
  },
  sinosphere: {
    deep: [38, 102, 104],
    mid: [52, 130, 128],
    shallow: [78, 162, 154],
    ripple: [114, 188, 176],
    foam: [170, 216, 204],
  },
  rainforest: {
    deep: [40, 118, 108],
    mid: [59, 156, 143],
    shallow: [88, 184, 168],
    ripple: [124, 208, 192],
    foam: [182, 232, 220],
  },
};

function readVarint(buf, pos) {
  let val = 0;
  let shift = 0;
  while (pos < buf.length) {
    const b = buf[pos++];
    val += (b & 0x7f) * (2 ** shift);
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return { val, pos };
}

function skipField(buf, pos, wireType) {
  if (wireType === 0) return readVarint(buf, pos).pos;
  if (wireType === 1) return pos + 8;
  if (wireType === 2) {
    const { val, pos: p2 } = readVarint(buf, pos);
    return p2 + val;
  }
  if (wireType === 5) return pos + 4;
  return buf.length;
}

function zigzag(n) {
  return (n >>> 1) ^ -(n & 1);
}

/**
 * Decode polygon paths from the `water` layer of a raw (or gzipped) MVT tile.
 * Returns { extent, paths: string[] } where each path is an SVG `d` string.
 */
export function decodeWaterPathsFromMvt(rawBuf) {
  if (!rawBuf || rawBuf.length < 2) return { extent: 4096, paths: [] };
  const buf = rawBuf[0] === 0x1f && rawBuf[1] === 0x8b ? zlib.gunzipSync(rawBuf) : rawBuf;

  let pos = 0;
  const paths = [];
  let extent = 4096;

  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.pos;
    const fieldNum = tag.val >>> 3;
    const wireType = tag.val & 7;
    if (fieldNum === 3 && wireType === 2) {
      const len = readVarint(buf, pos);
      const layerEnd = len.pos + len.val;
      const layer = parseLayer(buf, len.pos, layerEnd);
      if (layer.name === "water") {
        extent = layer.extent;
        for (const p of layer.paths) paths.push(p);
      }
      pos = layerEnd;
    } else {
      pos = skipField(buf, pos, wireType);
    }
  }
  return { extent, paths };
}

function parseLayer(buf, start, end) {
  let pos = start;
  let name = "";
  let extent = 4096;
  const featureSlices = [];

  while (pos < end) {
    const tag = readVarint(buf, pos);
    pos = tag.pos;
    const fieldNum = tag.val >>> 3;
    const wireType = tag.val & 7;
    if (fieldNum === 1 && wireType === 2) {
      const len = readVarint(buf, pos);
      name = buf.subarray(len.pos, len.pos + len.val).toString("utf8");
      pos = len.pos + len.val;
    } else if (fieldNum === 5 && wireType === 0) {
      const v = readVarint(buf, pos);
      extent = v.val || 4096;
      pos = v.pos;
    } else if (fieldNum === 2 && wireType === 2) {
      const len = readVarint(buf, pos);
      featureSlices.push([len.pos, len.pos + len.val]);
      pos = len.pos + len.val;
    } else {
      pos = skipField(buf, pos, wireType);
    }
  }

  const paths = [];
  if (name === "water") {
    for (const [fStart, fEnd] of featureSlices) {
      const d = parsePolygonFeature(buf, fStart, fEnd);
      if (d) paths.push(d);
    }
  }
  return { name, extent, paths };
}

function parsePolygonFeature(buf, start, end) {
  let pos = start;
  let geomType = 0;
  let geomStart = -1;
  let geomEnd = -1;

  while (pos < end) {
    const tag = readVarint(buf, pos);
    pos = tag.pos;
    const fieldNum = tag.val >>> 3;
    const wireType = tag.val & 7;
    if (fieldNum === 3 && wireType === 0) {
      const v = readVarint(buf, pos);
      geomType = v.val;
      pos = v.pos;
    } else if (fieldNum === 4 && wireType === 2) {
      const len = readVarint(buf, pos);
      geomStart = len.pos;
      geomEnd = len.pos + len.val;
      pos = geomEnd;
    } else {
      pos = skipField(buf, pos, wireType);
    }
  }

  // MVT GeomType 3 = POLYGON
  if (geomType !== 3 || geomStart < 0) return "";

  const cmds = [];
  let p = geomStart;
  while (p < geomEnd) {
    const v = readVarint(buf, p);
    cmds.push(v.val >>> 0);
    p = v.pos;
  }

  let cx = 0;
  let cy = 0;
  let i = 0;
  let d = "";
  while (i < cmds.length) {
    const cmdInt = cmds[i++];
    const cmdId = cmdInt & 0x7;
    const count = cmdInt >>> 3;
    if (cmdId === 1) {
      for (let k = 0; k < count && i + 1 < cmds.length; k++) {
        cx += zigzag(cmds[i++]);
        cy += zigzag(cmds[i++]);
        d += `M${cx} ${cy}`;
      }
    } else if (cmdId === 2) {
      for (let k = 0; k < count && i + 1 < cmds.length; k++) {
        cx += zigzag(cmds[i++]);
        cy += zigzag(cmds[i++]);
        d += `L${cx} ${cy}`;
      }
    } else if (cmdId === 7) {
      d += "Z";
    }
  }
  return d;
}

/**
 * Fetch and rasterize a 1024x1024 water mask for z14 tile (x14, y14) from vector PMTiles.
 * Returns { mask: Uint8Array (size*size, 0=land..255=water), waterFraction: number } or null.
 */
export async function buildZ14WaterMask(vecPm, x14, y14, size = 1024) {
  if (!vecPm) return null;
  let mvtBuf = null;
  let crop = null;

  const r14 = await vecPm.getZxy(14, x14, y14);
  if (r14 && r14.data) {
    mvtBuf = Buffer.from(r14.data);
  } else {
    // Fall back to parent z13 or z12 tile if z14 is absent
    const r13 = await vecPm.getZxy(13, Math.floor(x14 / 2), Math.floor(y14 / 2));
    if (r13 && r13.data) {
      mvtBuf = Buffer.from(r13.data);
      crop = { qx: x14 % 2, qy: y14 % 2, div: 2 };
    } else {
      const r12 = await vecPm.getZxy(12, Math.floor(x14 / 4), Math.floor(y14 / 4));
      if (r12 && r12.data) {
        mvtBuf = Buffer.from(r12.data);
        crop = { qx: x14 % 4, qy: y14 % 4, div: 4 };
      }
    }
  }

  if (!mvtBuf) return { mask: new Uint8Array(size * size), waterFraction: 0 };
  const { extent, paths } = decodeWaterPathsFromMvt(mvtBuf);
  if (paths.length === 0) return { mask: new Uint8Array(size * size), waterFraction: 0 };

  const vbSize = crop ? extent / crop.div : extent;
  const vbX = crop ? crop.qx * vbSize : 0;
  const vbY = crop ? crop.qy * vbSize : 0;

  const pathEls = paths.map((d) => `<path fill="#ffffff" fill-rule="evenodd" d="${d}"/>`).join("");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${vbX} ${vbY} ${vbSize} ${vbSize}">` +
    `<rect x="${vbX}" y="${vbY}" width="${vbSize}" height="${vbSize}" fill="#000000"/>` +
    pathEls +
    `</svg>`;

  const { data } = await sharp(Buffer.from(svg))
    .resize(size, size, { fit: "fill" })
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });

  let waterCount = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] >= 128) waterCount++;
  }
  return { mask: data, waterFraction: waterCount / data.length };
}

/**
 * Generate seamless theme-matched isometric pixel-art water in global tile coordinates,
 * and composite it cleanly over water pixels of an RGBA buffer (or generate a full water tile).
 */
export async function applyWaterMaskToTile(aiBuf, mask, x14, y14, themeKey, size = 1024) {
  const pal = WATER_PALETTES[themeKey] || WATER_PALETTES.isometric;

  // Compute blurred mask for smooth shoreline depth gradient (shallow water near coast)
  // NOTE: sharp .blur() promotes 1-ch raw to 3-ch sRGB unless .extractChannel(0) is chained!
  const { data: shoreDist } = await sharp(Buffer.from(mask), { raw: { width: size, height: size, channels: 1 } })
    .blur(6)
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Soft 1.2px feathered edge mask so coastline transitions cleanly without jagged aliasing
  const { data: softMask } = await sharp(Buffer.from(mask), { raw: { width: size, height: size, channels: 1 } })
    .blur(1.2)
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });

  let rgba;
  if (aiBuf) {
    const out = await sharp(aiBuf)
      .resize(size, size, { fit: "fill" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    rgba = out.data;
  } else {
    rgba = Buffer.alloc(size * size * 4, 255);
  }

  const gx0 = x14 * size;
  const gy0 = y14 * size;

  for (let py = 0; py < size; py++) {
    const gy = gy0 + py;
    // Pixel-art stepped 4px isometric water cells for crisp SimCity / pixel-art feel
    const cellY = Math.floor(gy / 4);
    for (let px = 0; px < size; px++) {
      const mIdx = py * size + px;
      const alpha = aiBuf ? softMask[mIdx] / 255 : 1.0;
      if (alpha <= 0.01) continue;

      const gx = gx0 + px;
      const cellX = Math.floor(gx / 4);

      // Depth factor: 0 = near shore (shallow), 1 = open deep water
      const depth = Math.min(1, Math.max(0, (shoreDist[mIdx] - 115) / 140));

      // Base color interpolated from shallow -> mid -> deep
      let r, g, b;
      if (depth < 0.5) {
        const t = depth * 2;
        r = pal.shallow[0] * (1 - t) + pal.mid[0] * t;
        g = pal.shallow[1] * (1 - t) + pal.mid[1] * t;
        b = pal.shallow[2] * (1 - t) + pal.mid[2] * t;
      } else {
        const t = (depth - 0.5) * 2;
        r = pal.mid[0] * (1 - t) + pal.deep[0] * t;
        g = pal.mid[1] * (1 - t) + pal.deep[1] * t;
        b = pal.mid[2] * (1 - t) + pal.deep[2] * t;
      }

      // Seamless global-coordinate isometric wave ripples (elongated horizontal/isometric glints)
      const w1 = Math.sin(gx * 0.032 + gy * 0.14 + Math.sin(gy * 0.028) * 1.6);
      const w2 = Math.sin(gx * 0.019 - gy * 0.095 + 1.7);
      const wave = (w1 + w2) * 0.5;
      if (wave > 0.72) {
        const wt = (wave - 0.72) / 0.28;
        r = r * (1 - wt * 0.42) + pal.ripple[0] * (wt * 0.42);
        g = g * (1 - wt * 0.42) + pal.ripple[1] * (wt * 0.42);
        b = b * (1 - wt * 0.42) + pal.ripple[2] * (wt * 0.42);
      } else if (wave < -0.62) {
        const dt = (-0.62 - wave) / 0.38;
        r *= 1 - dt * 0.09;
        g *= 1 - dt * 0.09;
        b *= 1 - dt * 0.09;
      }

      // Subtle crisp shoreline foam highlight right at the water-land boundary
      if (shoreDist[mIdx] < 155 && mask[mIdx] >= 128) {
        const ft = Math.max(0, 1 - (shoreDist[mIdx] - 95) / 60);
        r = r * (1 - ft * 0.35) + pal.foam[0] * (ft * 0.35);
        g = g * (1 - ft * 0.35) + pal.foam[1] * (ft * 0.35);
        b = b * (1 - ft * 0.35) + pal.foam[2] * (ft * 0.35);
      }

      const pIdx = mIdx * 4;
      if (aiBuf && alpha < 0.99) {
        rgba[pIdx] = Math.round(rgba[pIdx] * (1 - alpha) + r * alpha);
        rgba[pIdx + 1] = Math.round(rgba[pIdx + 1] * (1 - alpha) + g * alpha);
        rgba[pIdx + 2] = Math.round(rgba[pIdx + 2] * (1 - alpha) + b * alpha);
        rgba[pIdx + 3] = 255;
      } else {
        rgba[pIdx] = Math.round(Math.min(255, Math.max(0, r)));
        rgba[pIdx + 1] = Math.round(Math.min(255, Math.max(0, g)));
        rgba[pIdx + 2] = Math.round(Math.min(255, Math.max(0, b)));
        rgba[pIdx + 3] = 255;
      }
    }
  }

  return await sharp(rgba, { raw: { width: size, height: size, channels: 4 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}
