import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';

const EDITS = [
  {
    file: 'sinosphere_ref_16x9.jpg',
    prompt:
      'Edit input_image_0 to have completely uniform, even daylight color balance across the entire image: replace the warm tan-brown rocky hill in the top-left with lush jade-green pine forest matching the green trees, remove any harsh yellow-golden cast so roads are clean light-stone grey-cream, keep the exact East Asian dark-slate and jade-teal pagoda roofs, pink sakura trees, and clear jade-teal canal water.',
  },
  {
    file: 'cyber_ref_16x9.jpg',
    prompt:
      'Edit input_image_0 to have completely uniform, even cool overcast twilight lighting and color temperature across the entire image: replace the tan desert hill in the top-left and warm olive-green grass with deep cool slate-teal and muted pine-teal foliage (#2a4c54, #34585c) matching the cool steel-blue buildings (#3b4c5e, #54687a), dark asphalt roads (#2f3844), neon cyan/magenta/amber accents, and deep steel-teal canal water (#2b5769).',
  },
  {
    file: 'rainforest_ref_16x9.jpg',
    prompt:
      'Edit input_image_0 to have completely uniform, even glare-free daylight lighting across the entire image: replace the orange-tan cliff in the top-left with lush emerald rainforest foliage, brighten deep shadows slightly so all jungle canopies share one even lush emerald-green tone with subtle coral-red blossoms, warm cedar and terracotta roofs, and light warm stone paths.',
  },
];

fs.mkdirSync('edited_refs', { recursive: true });

for (const item of EDITS) {
  const imgBuf = fs.readFileSync(item.file);
  const form = new FormData();
  form.append('prompt', item.prompt);
  form.append('width', '1024');
  form.append('height', '576');
  form.append('steps', '4');
  form.append('input_image_0', new Blob([imgBuf], { type: 'image/jpeg' }), item.file);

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
