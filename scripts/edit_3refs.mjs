import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const SRC_FILE = 'rainforest_ref_16x9.jpg';

const EDITS = [
  {
    file: 'isometric_ref_16x9.jpg',
    prompt:
      'Restyle input_image_0 into classic SimCity / isometric.nyc daylight pixel-art 2.5D architectural cartography, keeping the exact 2.5D high-angle orthographic layout, varied building shapes, and cast shadows. Give neighboring buildings distinct varied colors (warm terracotta, sandstone, cream limestone, slate-blue, sage-green, brick-red, and glass-teal) with rooftop HVAC units and water towers, clean sandy-beige streets with crosswalks, green park trees, concrete seawall, and calm teal-blue harbour water. Crisp 1px dark ink outlines, full-bleed, no text, no borders.',
  },
  {
    file: 'ghibli_ref_16x9.jpg',
    prompt:
      'Restyle input_image_0 into hand-drawn Studio Ghibli cel-shaded 2.5D cartography, keeping the exact 2.5D high-angle orthographic layout, varied building shapes, and cast shadows. Use dark slate-teal outlines (#1e313d), cream-white stucco walls (#f5f2e1), and give neighboring buildings distinct varied roof colors (mossy meadow-green #6ea855, warm terracotta #cc6b47, ochre-gold, slate-blue, and coral-brick), sandy-beige roads (#d6b68b), lush green trees with marigold orange flowers (#e8a848), stone seawall, and calm mint-teal water (#4db3a2). Full-bleed, no text, no borders.',
  },
  {
    file: 'cyber_ref_16x9.jpg',
    prompt:
      'Restyle input_image_0 into glare-free overcast twilight Cyberpunk Night City 2.5D pixel-art cartography, keeping the exact 2.5D high-angle orthographic layout, varied building shapes, and cast shadows. Give neighboring buildings distinct varied facade and roof colors (deep indigo-violet #332e59, steel-blue #445a70, dark teal-slate #26505c, charcoal-plum #42354a, gunmetal #54687a) with crisp dark outlines (#18212b) and bright neon cyan (#00e5ff), hot magenta (#ff3385), electric purple, and warm amber (#ffaa2b) rooftop trim and lit windows, dark asphalt avenues (#2f3844), cool slate-teal park trees (#2a4c54), and deep steel-teal water (#2b5769). Balanced mid-tone exposure, never pitch-black, no text, no borders.',
  },
  {
    file: 'sinosphere_ref_16x9.jpg',
    prompt:
      'Restyle input_image_0 into bright daylight East Asian Sinosphere cel-shaded 2.5D architectural cartography, keeping the exact 2.5D high-angle orthographic layout, varied building shapes, and cast shadows. Transform roofs into sweeping upturned tiled eaves, pagodas, courtyard compounds, and timber halls, giving neighboring buildings distinct varied colors distributed across every block (imperial-gold #eb9b1c, sacred lapis-teal #19639e, jade-green #22734f, cinnabar-vermilion #d12130, warm cedar timber, white plaster, and charcoal-slate), warm stone streets with glowing amber and crimson lanterns, layered green pine and blooming pink sakura trees, stone seawall, and clear jade-teal water (#327e7c). Full-bleed, no text, no borders.',
  },
];

fs.mkdirSync('edited_refs', { recursive: true });
const imgBuf = fs.readFileSync(SRC_FILE);

for (const item of EDITS) {
  const form = new FormData();
  form.append('prompt', item.prompt);
  form.append('width', '1024');
  form.append('height', '576');
  form.append('steps', '4');
  form.append('input_image_0', new Blob([imgBuf], { type: 'image/jpeg' }), SRC_FILE);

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
