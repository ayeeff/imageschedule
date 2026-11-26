# imageschedule

Automated GitHub Actions scheduler for generating high-resolution **Studio Ghibli (`ghibli_ref.jpg` palette)** 2×2 isometric city-core artwork quadrants across **137 global cities** (Doha + Top 100 by population + GDP >\$200B flagships) and saving them directly to this repository.

## Setup (One-Time)
Add your Gemini API key in **Settings → Secrets and variables → Actions → New repository secret**:
- Name: `GEMINI_API_KEY`

## Schedule
- Runs automatically every 5 hours at `:30` (`30 */5 * * *`) via [.github/workflows/studioghibli-artwork.yml](.github/workflows/studioghibli-artwork.yml).
- Generates up to `3` cities (`12` quadrants) per wave, saves outputs under `artwork/<slug>/<slug>-ai-<qx>-<qy>.jpg`, updates `state/patched.json`, and commits directly to `main`.
- Exits cleanly on HTTP `429` / `RESOURCE_EXHAUSTED` so progress is preserved and resumed automatically on the next run.
- Can also be triggered manually via **Actions → Studio Ghibli AI Artwork Schedule → Run workflow** with custom `limit` or `cities`.

## Patching Generated Artwork into PMTiles
```powershell
git pull
bun D:\github\geo\isometric\scripts\patch_ai_studioghibli_core.mjs --slug=<slug> --quads-dir=D:\github\imageschedule\artwork\<slug>
```
