import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';

const EDITS = [
  {
    file: 'cyber_ref_16x9.jpg',
    prompt:
      'Edit input_image_0 into vibrant v5 Cyberpunk Night City isometric pixel-art with rich color variety across buildings: give different towers distinct varied facade colors (deep indigo-violet #332e59, cool steel-blue #445a70, dark teal-slate #26505c, warm charcoal-plum #42354a), bright glowing neon cyan (#00e5ff), hot magenta (#ff3385), electric purple (#a855f7), and warm amber (#ffaa2b) rooftop signs, trim strips, and lit windows, while keeping the forested hills cool slate-teal (#2a4c54) with zero tan/brown desert.',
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
