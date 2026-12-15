import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';

const EDITS = [
  {
    src: 'sinosphere_ref_forest.jpg',
    file: 'isometric_ref_forest.jpg',
    prompt:
      'Restyle input_image_0 into classic SimCity / isometric.nyc daylight cel-shaded 2.5D mountain forest cartography, keeping the exact top-down 2.5D terrain layout. Render layered emerald and bright green pixel-art broadleaf tree canopies with crisp 1px dark ink outlines, natural sandy-beige dirt clearings, rocky ridges, and thin mountain trails. Zero buildings, zero roads, zero water, full-bleed, no text, no borders.',
  },
  {
    src: 'sinosphere_ref_forest.jpg',
    file: 'studioghibli_ref_forest.jpg',
    prompt:
      'Restyle input_image_0 into hand-drawn Studio Ghibli cel-shaded 2.5D mountain forest cartography, keeping the exact top-down 2.5D terrain layout. Render lush sunlit meadow-green and deep-emerald tree canopies with dark slate-teal ink outlines (#1e313d), tiny marigold orange wildflower accents (#e8a848), grassy clearings, wooded ridges, and winding mountain trails. Zero buildings, zero roads, zero water, full-bleed, no text, no borders.',
  },
  {
    src: 'sinosphere_ref_forest.jpg',
    file: 'cyberpunk_ref_forest.jpg',
    prompt:
      'Restyle input_image_0 into glare-free overcast twilight Cyberpunk Night City cel-shaded 2.5D mountain forest cartography, keeping the exact top-down 2.5D terrain layout. Render layered cool slate-teal and muted emerald-teal tree canopies (#2a4c54, #34585c) with crisp dark outlines (#18212b), dark slate rocky ridges, and dim mountain trails. Balanced mid-tone exposure, never pitch-black, zero buildings, zero roads, zero water, full-bleed, no text, no borders.',
  },
  {
    src: 'sinosphere_ref_forest.jpg',
    file: 'rainforest_ref_forest.jpg',
    prompt:
      'Restyle input_image_0 into lush tropical Rainforest Solarpunk cel-shaded 2.5D jungle canopy cartography, keeping the exact top-down 2.5D terrain layout. Render dense layered sunlit emerald-green and lime tropical tree canopies (#2d6e36, #4fa347, #8bc34a) with dark forest-ink outlines (#1d2b22), bright coral-red flower clusters (#e05246), mossy ridges, and winding jungle trails. Zero buildings, zero roads, zero water, full-bleed, no text, no borders.',
  },
  {
    src: 'sinosphere_ref_water.jpg',
    file: 'isometric_ref_water.jpg',
    prompt:
      'Restyle input_image_0 into classic SimCity / isometric.nyc daylight cel-shaded open harbour water cartography. Uniform calm teal-blue open water with subtle gentle cel-shaded water ripples and crisp 1px dark ink linework. Zero land, zero islands, zero boats, zero piers, zero buildings, zero trees, full-bleed, no text, no borders.',
  },
  {
    src: 'sinosphere_ref_water.jpg',
    file: 'studioghibli_ref_water.jpg',
    prompt:
      'Restyle input_image_0 into hand-drawn Studio Ghibli cel-shaded open sea water cartography. Uniform calm mint-teal open water (#4db3a2) with subtle gentle cel-shaded water ripples and dark slate-teal ink linework (#1e313d). Zero land, zero islands, zero boats, zero piers, zero buildings, zero trees, full-bleed, no text, no borders.',
  },
  {
    src: 'sinosphere_ref_water.jpg',
    file: 'cyberpunk_ref_water.jpg',
    prompt:
      'Restyle input_image_0 into glare-free overcast twilight Cyberpunk Night City cel-shaded open sea water cartography. Uniform calm deep steel-teal open water (#2b5769) with subtle gentle cel-shaded water ripples and crisp dark outlines (#18212b). Zero land, zero islands, zero boats, zero piers, zero buildings, zero trees, full-bleed, no text, no borders.',
  },
  {
    src: 'sinosphere_ref_water.jpg',
    file: 'rainforest_ref_water.jpg',
    prompt:
      'Restyle input_image_0 into bright daylight tropical Rainforest Solarpunk cel-shaded open sea water cartography. Uniform calm turquoise-jade open water (#3b9c8f) with subtle gentle cel-shaded water ripples and dark forest-ink linework (#1d2b22). Zero land, zero islands, zero boats, zero piers, zero buildings, zero trees, full-bleed, no text, no borders.',
  },
];

fs.mkdirSync('edited_refs', { recursive: true });

for (const item of EDITS) {
  const imgBuf = fs.readFileSync(item.src);
  const form = new FormData();
  form.append('prompt', item.prompt);
  form.append('width', '1024');
  form.append('height', '576');
  form.append('steps', '4');
  form.append('input_image_0', new Blob([imgBuf], { type: 'image/jpeg' }), item.src);

  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: form,
  });
  if (!res.ok) throw new Error(`API ${res.status} for ${item.file}: ${await res.text()}`);
  const ct = res.headers.get('content-type') || '';
  let outBuf;
  if (ct.includes('application/json')) {
    const json = await res.json();
    outBuf = Buffer.from(json.result.image, 'base64');
  } else {
    outBuf = Buffer.from(await res.arrayBuffer());
  }
  await sharp(outBuf).resize(1024, 576).jpeg({ quality: 94 }).toFile(path.join('edited_refs', item.file));
  console.log('Edited', item.file);
}
