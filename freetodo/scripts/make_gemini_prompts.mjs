#!/usr/bin/env node
/**
 * freetodo/scripts/make_gemini_prompts.mjs
 *
 * Writes todo/imgtodo/<slug>/prompt.md for every in-progress suburb:
 * - Clear instructions to create all five images requested and loop over until all are created.
 * - All five style prompts for gemini.google.com with uniform file naming.
 * - All-in-one multi-style master prompt.
 *
 * Usage: bun freetodo/scripts/make_gemini_prompts.mjs
 */
import fs from "node:fs";
import path from "node:path";

const OUT = "D:/github/geo/site/todo/imgtodo";
const RENDERS = "D:/github/imageschedule/freetodo/renders";

const SUBURBS = [
  { slug: "the-pearl-qatar", rslug: "the-pearl-qatar", city: "doha", cityName: "Doha", name: "The Pearl-Qatar", tile: "z14/10538/6997", coords: "25.3712, 51.5515",
    land: "The Pearl-Qatar artificial island, marina crescent, luxury high-rises, and Arabian Gulf coastline",
    water: "Strictly preserve the entire Persian Gulf ocean, lagoon, and marina water body as calm, empty blue-teal stylized water matching the palette; NEVER draw buildings, skyscrapers, or city blocks on open water or canals." },
  { slug: "katara-cultural-village", rslug: "katara-cultural-village-west-bay-lagoon", city: "doha", cityName: "Doha", name: "Katara Cultural Village & West Bay Lagoon", tile: "z14/10537/6998", coords: "25.3596, 51.5260",
    land: "Katara amphitheatre, curved sandy Katara Beach crescent, traditional cultural pavilions and wind towers, the seaside promenade and jetty, and the West Bay Lagoon resort coast",
    water: "Keep the Persian Gulf and lagoon strictly as calm, empty stylized water matching the palette; NEVER draw buildings or city blocks on open water." },
  { slug: "box-hill-south", rslug: "box-hill-south-surrey-hills-east", city: "melbourne", cityName: "Melbourne", name: "Box Hill South / Surrey Hills East", tile: "z14/14796/10054", coords: "-37.8315, 145.1184",
    land: "the residential street grid, railway line, Gardiners Creek corridor, Surrey Park ovals, aquatic centre, school campus and brick commercial strips",
    water: "Render Gardiners Creek as a thin clear waterway; never draw buildings on it." },
  { slug: "mont-albert-box-hill-west", rslug: "mont-albert-box-hill-west", city: "melbourne", cityName: "Melbourne", name: "Mont Albert / Box Hill West", tile: "z14/14795/10053", coords: "-37.8141, 145.0964",
    land: "the leafy residential street grid, Whitehorse Road shopping strips, railway line, Elgar Park and local reserves",
    water: "Render creeks and ponds as thin clear waterways; never draw buildings on water." },
  { slug: "box-hill-central-box-hill-gardens", rslug: "box-hill-central-box-hill-gardens", city: "melbourne", cityName: "Melbourne", name: "Box Hill Central & Box Hill Gardens", tile: "z14/14796/10053", coords: "-37.8141, 145.1184",
    land: "the Box Hill Central shopping and transport hub, high-rise apartment towers, railway station and bus interchange, Box Hill Gardens and the surrounding street grid",
    water: "Render ponds in Box Hill Gardens as small clear water; never draw buildings on water." },
  { slug: "mount-dandenong-west-montrose-foothills", rslug: "mount-dandenong-west-montrose-foothills", city: "melbourne", cityName: "Melbourne", name: "Mount Dandenong West / Montrose Foothills", tile: "z14/14806/10054", coords: "-37.8315, 145.3381",
    land: "forested gullies, winding mountain roads, garden clearings and small hillside cottages; STRICTLY NO skyscrapers or dense urban blocks",
    water: "Render any dams or creeks as small clear water; never draw buildings on water." },
];

const STYLES = [
  { key: "isometric", file: "iso.jpg", ref: "isometric_ref.jpg", label: "Isometric / SimCity",
    look: "crisp isometric.nyc / classic SimCity 2000-3000 daylight 3D pixel-art illustration style with razor-sharp isometric buildings, clean 1px dark architectural outlines, crisp window grids, varied concrete, limestone, brick and glass facades, sunlit asphalt roads with lane markings, lush bright green pixel-art trees and crisp blue-teal water" },
  { key: "studioghibli", file: "studio.jpg", ref: "ghibli_ref.jpg", label: "Studio Ghibli",
    look: "hand-drawn Studio Ghibli pixel-art and cel-shaded architectural style: dark slate-teal outlines (#1e313d), sunlit cream-white stucco walls (#f5f2e1), mossy meadow-green and mint-teal rooftops, occasional terracotta roofs (#cc6b47), calm sandy-beige roads (#d6b68b), mint-teal water (#4db3a2) and lush stepped green trees with marigold flowers" },
  { key: "cyberpunk", file: "night.jpg", ref: "cyber_ref.jpg", label: "Cyberpunk Night City",
    look: "Cyberpunk Night City 3D pixel-art style under even, glare-free overcast twilight: slate-blue and gunmetal megabuildings (#3b4c5e, #54687a), crisp dark outlines (#18212b), vibrant neon cyan (#00e5ff), hot magenta (#ff3385) and warm amber (#ffaa2b) signs and lit windows, dark asphalt roads (#2f3844) and deep steel-teal water (#2b5769). Balanced matte mid-tones: NO sun glare, NO bloom, never pitch-black" },
  { key: "sinosphere", file: "sino.jpg", ref: "sinosphere_ref.jpg", label: "Sinosphere",
    look: "East Asian Sinosphere 3D pixel-art style in bright warm golden-hour light: sweeping upturned tiled eaves, warm slate roofs, lapis-teal and imperial-gold glazed pagoda roofs, sunlit cedar timber shopfronts, vermilion columns, glowing amber and crimson paper lanterns along stone courtyards, clear jade-teal water, pine and pink sakura trees. Bright and well lit, never overly dark" },
  { key: "rainforest", file: "rain.jpg", ref: "rainforest_ref.jpg", label: "Rainforest Solarpunk",
    look: "overgrown rainforest solarpunk anime 3D pixel-art style: multi-tiered weathered cedar and teak timber buildings (#6b472d, #8c5d38) with dark forest-ink outlines (#1d2b22), sun-baked terracotta and rust-red gabled roofs, elevated timber skybridges, rooftop gardens, cascading emerald vines, dense tropical canopy (#2d6e36, #4fa347, #8bc34a) with coral-red flower clusters, warm stone alleys and clear turquoise-jade water (#3b9c8f)" },
];

const FORMAT = "Output: 1:1 square, 1024x1024 pixels, full-bleed edge-to-edge orthographic 3D isometric map tile. No borders, no white margins, no text labels, no sky or horizon.";

function prompt(s, st) {
  return `Transform Image 1 (the aerial satellite map tile of ${s.name}, ${s.cityName}) into the exact ${st.look}, matching the style and palette of Image 2.

CRITICAL MAP TILE CONSTRAINTS:
1. CRITICAL: Create all five images requested in the prompt. Loop over until all are created without stopping early.
2. Spatial alignment: keep every road, intersection, coastline, river, railway, park and building footprint in the EXACT same position and orientation as Image 1 so adjacent map tiles stitch seamlessly. Landmarks to preserve: ${s.land}.
3. Water: ${s.water}
4. ${FORMAT}`;
}

function masterAllInOnePrompt(s) {
  const prefix = `${s.rslug}-${s.tile.replace("z14/", "z14-").replace("/", "-")}`;
  return `You are generating 3D isometric pixel-art map tiles for ${s.name}, ${s.cityName} (Web Mercator tile ${s.tile}, centre ${s.coords}).

Image 1 is the ground-truth aerial satellite map tile (satellite-ref-1024x1024.jpg).
Images 2 through 6 are the five style references (isometric_ref.jpg, ghibli_ref.jpg, cyber_ref.jpg, sinosphere_ref.jpg, rainforest_ref.jpg).

CRITICAL REQUIREMENT:
Create ALL FIVE images requested in the prompt. Loop over sequentially until all 5 styles are created without stopping:

1. LAYER 1 — ISOMETRIC / SIMCITY:
   Transform Image 1 into classic SimCity 2000-3000 / Isometric.nyc daylight 3D pixel-art style matching isometric_ref.jpg. Crisp 1px dark outlines, concrete/brick/glass facades, sunlit roads with lane markings, lush green trees.
   Save as: ${prefix}-isometric.jpg

2. LAYER 2 — STUDIO GHIBLI:
   Transform Image 1 into hand-drawn Studio Ghibli cel-shaded watercolor style matching ghibli_ref.jpg. Cream stucco walls (#f5f2e1), dark slate-teal outlines (#1e313d), mossy green rooftops, terracotta roofs (#cc6b47), sandy roads, mint-teal water (#4db3a2).
   Save as: ${prefix}-studioghibli.jpg

3. LAYER 3 — CYBERPUNK NIGHT CITY:
   Transform Image 1 into Cyberpunk Night City style matching cyber_ref.jpg under even overcast twilight. Slate-blue megabuildings (#3b4c5e), dark outlines, neon cyan (#00e5ff), hot magenta (#ff3385) and amber (#ffaa2b) signs, dark asphalt roads (#2f3844), deep steel-teal water. No glare, no bloom.
   Save as: ${prefix}-cyberpunk.jpg

4. LAYER 4 — SINOSPHERE:
   Transform Image 1 into East Asian Sinosphere style matching sinosphere_ref.jpg in bright golden-hour light. Upturned tiled eaves, lapis and gold pagoda roofs, timber shopfronts, vermilion columns, glowing paper lanterns, jade-teal water, sakura and pine trees.
   Save as: ${prefix}-sinosphere.jpg

5. LAYER 5 — RAINFOREST SOLARPUNK:
   Transform Image 1 into overgrown rainforest solarpunk anime style matching rainforest_ref.jpg. Cedar/teak timber structures, terracotta gabled roofs, skybridges, cascading emerald vines, dense tropical canopy with coral-red flowers, warm stone alleys, turquoise-jade water.
   Save as: ${prefix}-rainforest.jpg

SHARED CRITICAL CONSTRAINTS FOR ALL 5 IMAGES:
- Exact spatial alignment: keep every road, intersection, coastline, river, park and building footprint in the EXACT same position and orientation as Image 1 so adjacent tiles stitch seamlessly. Preserve: ${s.land}.
- Water invariant: ${s.water}
- Output format: Strictly 1:1 square ratio (1024x1024 pixels), full-bleed edge-to-edge. Zero outer borders, zero white margins, zero text labels, no sky or horizon.
- CRITICAL: Create all five images requested in the prompt. Loop over until all are created.`;
}

for (const s of SUBURBS) {
  const have = (k) => fs.existsSync(path.join(RENDERS, s.city, `${s.rslug}-${s.tile.replace("z14/", "z14-").replace("/", "-")}-${k}.jpg`));
  const fname = (st) => `${s.rslug}-${s.tile.replace("z14/", "z14-").replace("/", "-")}-${st.key}.jpg`;
  const rows = STYLES.map((st) => `| ${st.label} | ${have(st.key) ? "✅ done" : "⬜ needed"} | \`${st.ref}\` | \`${fname(st)}\` |`);
  const blocks = STYLES.map((st) => `### ${st.label} — ${have(st.key) ? "✅ already done (optional redo)" : "⬜ NEEDED"}

Attach: \`satellite-ref-1024x1024.jpg\` (Image 1) + \`${st.ref}\` (Image 2). Save the result as \`${fname(st)}\`.

\`\`\`text
${prompt(s, st)}
\`\`\``);
  const md = `# Gemini prompts: ${s.name} (${s.cityName})

> [!IMPORTANT]
> **CRITICAL:** Create all five images requested in the prompt. Loop over until all 5 layers are created and saved using the uniform file naming structure below.

- **Tile:** \`${s.tile}\` — centre \`${s.coords}\`
- **Image 1 (always):** \`satellite-ref-1024x1024.jpg\` in this folder
- **Size / ratio:** 1:1 square, 1024x1024 px (2048x2048 is fine, it is downscaled on upload)
- Open gemini.google.com, attach the reference images, paste the prompt, then save the results into this folder using the exact filenames shown.
- **File naming (uniform):** \`<suburb-slug>-z14-<x>-<y>-<style>.jpg\` — for this suburb \`${s.rslug}-${s.tile.replace("z14/", "z14-").replace("/", "-")}-<style>.jpg\`, where \`<style>\` is one of \`isometric | studioghibli | cyberpunk | sinosphere | rainforest\`. Same names as the GitHub repo and R2, so files upload with no renaming.

## Layer status

| Layer | Status | Image 2 (style ref) | Save as |
|---|---|---|---|
${rows.join("\n")}

---

## 🔄 All-In-One Multi-Style Prompt (Create All 5 Layers in One Loop)

Attach \`satellite-ref-1024x1024.jpg\` along with the style reference images (\`isometric_ref.jpg\`, \`ghibli_ref.jpg\`, \`cyber_ref.jpg\`, \`sinosphere_ref.jpg\`, \`rainforest_ref.jpg\`), then paste:

\`\`\`text
${masterAllInOnePrompt(s)}
\`\`\`

---

## 🎨 Individual Per-Style Prompts

${blocks.join("\n\n")}
`;
  fs.mkdirSync(path.join(OUT, s.slug), { recursive: true });
  fs.writeFileSync(path.join(OUT, s.slug, "prompt.md"), md);
  console.log(`${s.slug}: ${STYLES.filter((st) => !have(st.key)).map((st) => st.key).join(", ") || "all done"} needed`);
}
