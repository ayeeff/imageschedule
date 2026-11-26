/**
 * scripts/lib/themes.mjs
 *
 * Theme configurations for Cloudflare Workers AI (@cf/black-forest-labs/flux-2-klein-9b)
 * direct-to-R2 isometric city-core generation.
 */

export const THEMES = {
  studioghibli: {
    suffix: "studioghibli",
    label: "Studio Ghibli 3D Pixel Art",
    styleRef: "ghibli_ref.jpg",
    styleMime: "image/jpeg",
    stateFile: "state/r2-patched.json",
    bg: { r: 214, g: 182, b: 139, alpha: 1 },
    alreadyOnR2: ["tokyo", "melbourne", "doha", "beijing", "hongkong"],
    prompt: (slug, quad) =>
      `Transform image 0 (orthographic isometric city map of ${slug}, ${quad} quadrant) into the exact crisp ` +
      `hand-drawn Studio Ghibli pixel-art and cel-shaded architectural style and color palette of image 1. ` +
      `Keep every road, intersection, river, coastline, railway, park, and city block in the exact same position ` +
      `and orientation as image 0 so adjacent tiles stitch seamlessly. Render crisp, distinct 3D isometric buildings ` +
      `(not a blur) with dark slate-teal outlines (#1e313d), sunlit cream-white stucco walls (#f5f2e1), cool ` +
      `slate-teal shaded sides (#446273), mossy meadow-green and mint-teal rooftops (#6ea855, #4db3a2), ` +
      `occasional warm terracotta brick roofs (#cc6b47), calm warm sandy-beige roads (#d6b68b), mint-teal water ` +
      `(#4db3a2), lush stepped green park trees with marigold orange flowers (#e8a848), and subtle map-scale ` +
      `Studio Ghibli touches (a tiny Totoro in a park clearing or black cat Jiji on a terracotta roof). ` +
      `Full-bleed edge-to-edge isometric map tile, no borders, no frames, no text, no sky horizon.`,
    safePrompt: (slug) =>
      `Hand-painted architectural isometric map illustration of ${slug} in soft Studio Ghibli watercolor and cel-shaded style matching image 1, preserving the exact streets, parks, rivers, and buildings of image 0. Calm sandy roads, mint-teal water, cream buildings, green trees, no text, no borders.`,
  },

  cyberpunk: {
    suffix: "cyberpunk",
    label: "Cyberpunk Neon 3D Pixel Art",
    styleRef: "cyber_ref.png",
    styleMime: "image/png",
    stateFile: "state/r2-patched-cyberpunk.json",
    bg: { r: 7, g: 8, b: 26, alpha: 1 },
    alreadyOnR2: [],
    prompt: (slug, quad) =>
      `Transform image 0 (orthographic isometric city map of ${slug}, ${quad} quadrant) into the exact crisp ` +
      `cyberpunk neon pixel-art architectural style and color palette of image 1. ` +
      `Keep every road, intersection, river, coastline, railway, park, and city block in the exact same position ` +
      `and orientation as image 0 so adjacent tiles stitch seamlessly. Render razor-sharp, distinct 3D isometric ` +
      `futuristic skyscrapers and blocks with deep midnight navy/indigo shadows (#07081a, #121742), cobalt and ` +
      `violet glass facades (#1659e6, #4e3b84), glowing neon cyan (#00f0ff) and hot magenta/pink (#ff2aa3) roof ` +
      `signs and holographic strips, warm amber lit window grids (#ffc44d), rain-slicked dark asphalt roads ` +
      `reflecting neon cyan and magenta light, and dark indigo water with glowing reflections. ` +
      `Full-bleed edge-to-edge isometric map tile, no borders, no frames, no text labels, no sky horizon.`,
    safePrompt: (slug) =>
      `Crisp isometric pixel-art night city map illustration of ${slug} in neon cyan, cobalt blue, violet, and magenta cyberpunk style matching image 1, strictly preserving the exact roads, rivers, parks, and building blocks of image 0. No text, no borders.`,
  },

  sinosphere: {
    suffix: "sinosphere",
    label: "Sinosphere Asian 3D Pixel Art",
    styleRef: "sinosphere_ref.jpg",
    styleMime: "image/jpeg",
    stateFile: "state/r2-patched-sinosphere.json",
    bg: { r: 31, g: 34, b: 43, alpha: 1 },
    alreadyOnR2: [],
    prompt: (slug, quad) =>
      `Transform image 0 (orthographic isometric city map of ${slug}, ${quad} quadrant) into the exact crisp ` +
      `East Asian Sinosphere pixel-art architectural style and warm dusk lantern palette of image 1. ` +
      `Keep every road, intersection, river, coastline, railway, park, and city block in the exact same position ` +
      `and orientation as image 0 so adjacent tiles stitch seamlessly. Render razor-sharp, distinct 3D isometric ` +
      `East Asian buildings with sweeping upturned tiled eaves, charcoal slate roofs, sacred lapis-teal and ` +
      `imperial gold glazed pagoda roofs, warm cedar timber shopfronts, vermilion columns, glowing amber and ` +
      `crimson hanging paper lanterns along streets, stone courtyard alleys, serene jade-teal waterways, and ` +
      `lush dark pine and blooming pink sakura trees in parks. ` +
      `Full-bleed edge-to-edge isometric map tile, no borders, no frames, no text, no sky horizon.`,
    safePrompt: (slug) =>
      `Crisp isometric pixel-art East Asian architectural city map of ${slug} matching the warm dusk lantern, tiled-roof, timber shopfront, and sakura garden style of image 1, strictly preserving the exact roads, rivers, parks, and building footprints of image 0. No text, no borders.`,
  },

  isometric: {
    suffix: "isometric",
    label: "Isometric.nyc SimCity 3D Pixel Art",
    styleRef: "isometric_ref.jpg",
    styleMime: "image/jpeg",
    stateFile: "state/r2-patched-isometric.json",
    bg: { r: 220, g: 213, b: 194, alpha: 1 },
    alreadyOnR2: ["melbourne"],
    prompt: (slug, quad) =>
      `Transform image 0 (orthographic isometric city map of ${slug}, ${quad} quadrant) into the exact crisp ` +
      `isometric.nyc / classic SimCity 2000-3000 daylight architectural pixel-art illustration style of image 1. ` +
      `Keep every road, intersection, river, coastline, railway, park, and city block in the exact same position ` +
      `and orientation as image 0 so adjacent tiles stitch seamlessly. Render razor-sharp, distinct 3D isometric ` +
      `buildings with clean 1px dark architectural outlines, crisp window grids, varied concrete, limestone, brick, ` +
      `and glass-curtain-wall facades, detailed rooftop HVAC units and water towers, clean sunlit asphalt avenues ` +
      `with lane markings, lush bright green pixel-art park trees, and crisp blue-teal rivers and harbors. ` +
      `Full-bleed edge-to-edge isometric map tile, no borders, no frames, no text, no sky horizon.`,
    safePrompt: (slug) =>
      `Crisp daylight isometric pixel-art architectural city map illustration of ${slug} in classic SimCity / isometric.nyc style matching image 1, strictly preserving the exact roads, rivers, parks, and buildings of image 0. No text, no borders.`,
  },

  rainforest: {
    suffix: "rainforest",
    baseSuffix: "studioghibli",
    label: "Rainforest Solarpunk 3D Pixel Art",
    styleRef: "rainforest_ref.jpg",
    styleMime: "image/jpeg",
    stateFile: "state/r2-patched-rainforest.json",
    bg: { r: 79, g: 138, b: 71, alpha: 1 },
    alreadyOnR2: [],
    prompt: (slug, quad) =>
      `Transform image 0 (orthographic isometric city map of ${slug}, ${quad} quadrant) into the exact crisp ` +
      `overgrown rainforest solarpunk anime pixel-art architectural style and lush daylight palette of image 1. ` +
      `Keep every road, intersection, river, coastline, railway, park, and city block in the exact same position ` +
      `and orientation as image 0 so adjacent tiles stitch seamlessly. Render crisp, distinct 3D isometric ` +
      `multi-tiered weathered cedar and teak timber buildings (#6b472d, #8c5d38) with dark forest-ink outlines ` +
      `(#1d2b22), sun-baked terracotta and rust-red gabled roofs (#c9643b, #b85634), elevated timber-and-steel ` +
      `skybridges linking stacked rooftops, lush cascading emerald rainforest vines, rooftop potted gardens, ` +
      `dense tropical canopy trees (#2d6e36, #4fa347, #8bc34a) with occasional bright coral-red flower clusters ` +
      `(#e05246), sun-dappled cobblestone alleys and warm stone streets (#c9b79c), and clear turquoise-jade ` +
      `rainforest rivers and waterways (#3b9c8f). ` +
      `Full-bleed edge-to-edge isometric map tile, no borders, no frames, no text, no sky horizon.`,
    safePrompt: (slug) =>
      `Crisp daylight isometric pixel-art architectural city map illustration of ${slug} in lush overgrown tropical rainforest timber-village and terracotta-roof style matching image 1, strictly preserving the exact roads, rivers, parks, and building footprints of image 0. No text, no borders.`,
  },
};
