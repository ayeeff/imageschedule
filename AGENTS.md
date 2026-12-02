# AGENTS.md — `ayeeff/imageschedule`

## CRITICAL — Mandatory Pre-Patch Backup Before Any Destructive `-pmtiles` Patch

Before running ANY `.pmtiles` patch, in-place rewrite, water-mask compositing (`--water-mask-only`), style re-grading, or batch transform that uniformly deletes or destructively overwrites existing tile data in R2 (`globe/data/<slug>-2d/<slug>-*.pmtiles`):

1. **Always create an immutable pre-patch backup first** — snapshot the live R2 object via server-side `CopyObjectCommand` to `backups/pmtiles/<YYYYMMDD>/<slug>-<theme>.pmtiles` (and do NOT overwrite an existing same-day backup so the original pre-patch state is preserved across retries).
2. **Never sync an unverified destructive overwrite on top of the only Google Drive mirror (`gdrive:Backups/r2-globe`).** Visually verify sample tiles first; if archiving before a batch run, snapshot to a dated prefix `gdrive:Backups/r2-globe-snapshots/<YYYYMMDD>/`.
3. **Every new `-pmtiles` patch script in `scripts/` or `freetodo/scripts/` MUST enforce this pre-patch backup automatically before `PutObjectCommand`.**

## Water Mask Invariant

- `scripts/lib/water_mask.mjs` + `scripts/lib/water_mvt_filter.mjs` must ONLY apply synthetic water fill on **pure unimpeded open-water tiles** (`waterFraction >= 0.96 && !hasBridgesOverWater`, i.e. pure sea/ocean/wide-bay/Great-Lake tiles with zero land, zero buildings, and zero bridges).
- **NEVER paste a flat 2D water cutout over existing AI-rendered coastal buildings, piers, bridges, urban rivers, canals, ponds, or pools.** On mixed coastal tiles (`wf < 0.96`), guide FLUX.2 via `WATER_PROMPT_SUFFIX` during generation instead of post-compositing flat water over buildings.

## Paid API Approval Gate

- Before dispatching any GitHub Actions workflow or batch run that calls a paid API (e.g., Cloudflare Workers AI FLUX.2), stop and confirm the exact scope (cities, tile count, estimated cost) with the user first.
