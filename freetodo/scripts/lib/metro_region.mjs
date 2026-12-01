import fs from "node:fs";
import path from "node:path";

const REGIONS = [
  "metro_eastasia",
  "metro_eu",
  "metro_mena",
  "metro_others",
  "metro_theamericas",
  "metro_useast",
  "metro_uswest",
];

let cache = null;
export function cityToMetroRepo(citySlug) {
  if (!cache) {
    cache = new Map();
    for (const r of REGIONS) {
      const p = path.join("D:/github", r, "metro-transit-groups.json");
      if (!fs.existsSync(p)) continue;
      const d = JSON.parse(fs.readFileSync(p, "utf8"));
      for (const g of d.groups || []) {
        for (const c of g.cities || []) cache.set(c.split(":")[0].toLowerCase(), `ayeeff/${r}`);
      }
    }
  }
  return cache.get(citySlug.toLowerCase()) || null;
}

export function allMetroRepos() {
  return REGIONS.map((r) => `ayeeff/${r}`);
}
