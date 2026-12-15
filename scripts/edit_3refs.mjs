import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';

const STYLES = [
  {
    key: 'isometric',
    prompt:
      'Elevated 45-degree isometric miniature city map illustration, fine-grained dense urban blocks, diagonal avenues, dramatic variety of building heights and shapes: mix tall 6-story glass-and-limestone setback towers, medium 3-story L-shaped and courtyard apartment blocks, cylindrical domed civic halls, stepped brick townhouses, and tiny 1-story corner kiosks—every neighboring building in a different color (terracotta, sandstone, cream, slate-blue, sage-green, brick-red, glass-teal) with two visible side facades and varied flat, pitched, and domed roofs, lush street trees, natural sandy-green shoreline meeting smooth turquoise coastal water in the lower right corner with natural shoreline waves and no piers, no jetties, no boxy seawalls. Crisp hand-inked architectural outlines, warm daylight, soft directional drop shadows, cohesive cel-shaded isometric game-art palette, uniform 1:10000 miniature map scale, full-bleed edge to edge, no borders, no text.',
  },
  {
    key: 'studioghibli',
    prompt:
      'Elevated 45-degree isometric miniature city map illustration in hand-drawn Studio Ghibli cel-shaded style, fine-grained dense urban blocks, diagonal avenues, dramatic variety of building heights and shapes: mix tall 5-story clock-tower and stepped conservatory buildings, medium 3-story U-shaped courtyard villas, round domed observatories, long gabled rowhouses, and tiny 1-story garden cottages and market stalls in varied colors (mossy meadow-green, warm terracotta, ochre-gold, slate-blue, cream-white stucco, coral-brick) with two visible side facades, lush street trees with marigold orange flowers, natural sandy-green shoreline meeting smooth mint-teal coastal water in the lower right corner with natural shoreline waves and no piers, no jetties, no boxy seawalls. Crisp dark slate-teal hand-inked outlines, warm daylight, soft directional drop shadows, uniform 1:10000 miniature map scale, full-bleed edge to edge, no borders, no text.',
  },
  {
    key: 'cyberpunk',
    prompt:
      'Elevated 45-degree isometric miniature city map illustration in glare-free overcast twilight Cyberpunk Night City cel-shaded pixel-art style, fine-grained dense urban blocks, diagonal avenues, dramatic variety of building heights and shapes: mix towering 8-story tapered megabuildings and stepped brutalist skyscrapers, medium 3-story L-shaped tech complexes, cylindrical radar/dome hubs, low flat-roofed industrial warehouses, and tiny 1-story neon street kiosks in varied colors (deep indigo-violet, steel-blue, dark teal-slate, charcoal-plum, gunmetal) with two visible side facades, neon cyan, hot magenta, electric purple, and warm amber trim and lit windows, dark asphalt streets, slate-teal park trees, natural dark rocky-sand shoreline meeting smooth deep steel-teal coastal water in the lower right corner with natural shoreline waves and no piers, no jetties, no boxy seawalls. Crisp dark ink outlines, balanced mid-tone exposure, uniform 1:10000 miniature map scale, full-bleed edge to edge, no borders, no text.',
  },
  {
    key: 'rainforest',
    prompt:
      'Elevated 45-degree isometric miniature city map illustration in lush overgrown Rainforest Solarpunk cel-shaded style, fine-grained dense urban blocks, diagonal stone avenues, dramatic variety of building heights and shapes: mix tall 5-story terraced timber-and-stone canopy towers linked by skybridges, medium 3-story courtyard lodges, round conical thatched rotundas, long gabled stilt halls, and tiny 1-story vine-covered huts in varied colors (sun-baked terracotta, rust-red, warm cedar, moss-green, ochre-thatch, weathered teal-copper) with two visible side facades, dense tropical canopy trees with coral-red flower clusters, natural sandy-green shoreline meeting smooth turquoise-jade coastal water in the lower right corner with natural shoreline waves and no piers, no jetties, no boxy seawalls. Crisp dark forest-ink outlines, warm daylight, soft directional drop shadows, uniform 1:10000 miniature map scale, full-bleed edge to edge, no borders, no text.',
  },
  {
    key: 'sinosphere',
    prompt:
      'Elevated 45-degree isometric miniature city map illustration in bright daylight East Asian Sinosphere cel-shaded style, fine-grained dense urban blocks, diagonal stone avenues, dramatic variety of building heights and shapes: mix tall 5-tiered octagonal pagodas and 4-story bell towers, medium 2-story U-shaped siheyuan courtyard halls, round hexagonal garden pavilions, long tiled rowhouses, and tiny 1-story gatehouse kiosks with two visible side facades, sweeping upturned tiled eaves, and varied roof/facade colors across every block (imperial-gold, sacred lapis-teal, jade-green, cinnabar-vermilion, warm cedar timber, white plaster, charcoal-slate), glowing red/amber lanterns, pine and blooming pink sakura trees, natural sandy-green shoreline meeting smooth clear jade-teal coastal water in the lower right corner with natural shoreline waves and no piers, no jetties, no boxy seawalls. Crisp dark ink outlines, warm daylight, soft directional drop shadows, uniform 1:10000 miniature map scale, full-bleed edge to edge, no borders, no text.',
  },
];

async function runFlux(form) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: form,
  });
  if (!res.ok) throw new Error(`API ${res.status}: ${await res.text()}`);
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const json = await res.json();
    return Buffer.from(json.result.image, 'base64');
  }
  return Buffer.from(await res.arrayBuffer());
}

fs.mkdirSync('edited_refs', { recursive: true });

for (const s of STYLES) {
  // 1. Generate 1024x1024 true 45-degree oblique master
  const f1 = new FormData();
  f1.append('prompt', s.prompt);
  f1.append('width', '1024');
  f1.append('height', '1024');
  f1.append('steps', '4');
  const raw1x1 = await runFlux(f1);
  const buf1x1 = await sharp(raw1x1).resize(1024, 1024, { fit: 'cover' }).jpeg({ quality: 94 }).toBuffer();
  fs.writeFileSync(path.join('edited_refs', `${s.key}_ref_master.jpg`), buf1x1);
  fs.writeFileSync(path.join('edited_refs', `${s.key}_ref_1x1.jpg`), buf1x1);

  // 2. Outpaint horizontally to 1024x576 while keeping identical 576x576 center scale
  const center576 = await sharp(buf1x1).resize(576, 576, { fit: 'fill' }).toBuffer();
  const seed16x9 = await sharp(center576)
    .extend({ top: 0, bottom: 0, left: 224, right: 224, extendWith: 'mirror' })
    .jpeg({ quality: 92 })
    .toBuffer();

  const f2 = new FormData();
  f2.append(
    'prompt',
    'Seamlessly outpaint and extend the left and right edges of input_image_0 horizontally to fill the 16:9 frame while keeping the central urban and coastal scene, building scale, 45-degree oblique projection, line weights, and colors completely unchanged. Full-bleed edge to edge, no borders, no text.'
  );
  f2.append('width', '1024');
  f2.append('height', '576');
  f2.append('steps', '4');
  f2.append('input_image_0', new Blob([seed16x9], { type: 'image/jpeg' }), `${s.key}_seed.jpg`);
  const raw16x9 = await runFlux(f2);
  const out16x9 = await sharp(raw16x9)
    .resize(1024, 576, { fit: 'fill' })
    .composite([{ input: center576, left: 224, top: 0 }])
    .jpeg({ quality: 94 })
    .toBuffer();
  fs.writeFileSync(path.join('edited_refs', `${s.key}_ref_16x9.jpg`), out16x9);
  fs.writeFileSync(path.join('edited_refs', `${s.key}_ref.jpg`), out16x9);
  console.log('Built 4 refs for', s.key);
}
