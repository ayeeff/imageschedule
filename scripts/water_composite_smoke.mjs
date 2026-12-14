// Self-test for the deterministic water composite guard.
// Pure: no sharp pipeline, no PMTiles, no network, no paid call.
// Run: node scripts/water_composite_smoke.mjs
import {
  evaluateCompositeGuard,
  COMPOSITE_STATUSES as S,
  WATER_COMPOSITE_MASK_DELTA,
} from "./lib/water_composite.mjs";

let pass = 0;
const fails = [];
function check(name, cond, detail = "") {
  if (cond) pass++;
  else fails.push(`${name}${detail ? ` (${detail})` : ""}`);
}

// A healthy composited cell: mask and preflight agree closely.
let g = evaluateCompositeGuard({ maskWaterFraction: 0.325, verifiedWaterFraction: 0.32, verified: true });
check("agreeing mask applies", g.apply === true);
check("agreeing mask status", g.status === S.COMPOSITED);
check("delta is absolute", Math.abs(g.delta - 0.005) < 1e-9, `delta=${g.delta}`);

// Unverified claim must never paint, even with a perfect-looking mask.
g = evaluateCompositeGuard({ maskWaterFraction: 0.75, verifiedWaterFraction: 0.75, verified: false });
check("unverified refuses", g.apply === false);
check("unverified status", g.status === S.NOT_VERIFIED);

// Verified zero water (a dry cell) must never be painted.
g = evaluateCompositeGuard({ maskWaterFraction: 0.5, verifiedWaterFraction: 0, verified: true });
check("verified-0 refuses", g.apply === false);
check("verified-0 status", g.status === S.NO_VERIFIED_WATER);

// An empty re-derived mask must not paint.
g = evaluateCompositeGuard({ maskWaterFraction: 0, verifiedWaterFraction: 0.3, verified: true });
check("empty mask refuses", g.apply === false);
check("empty mask status", g.status === S.MASK_EMPTY);

// Just past the limit refuses; exactly at the limit applies.
g = evaluateCompositeGuard({ maskWaterFraction: 0.37, verifiedWaterFraction: 0.3, verified: true });
check("over limit refuses", g.apply === false);
check("over limit status", g.status === S.MASK_MISMATCH);
g = evaluateCompositeGuard({ maskWaterFraction: 0.36, verifiedWaterFraction: 0.3, verified: true });
check("at limit applies", g.apply === true, `status=${g.status}`);

// The stale-claim case that burned the 13 Dec set: preflight says 2%, the mask
// says 48%. This must refuse rather than paint a lake over land.
g = evaluateCompositeGuard({ maskWaterFraction: 0.48, verifiedWaterFraction: 0.02, verified: true });
check("stale claim refuses", g.apply === false);
check("stale claim status", g.status === S.MASK_MISMATCH);

// Reservoir/canal case: the ocean-only mask is far narrower than the satellite
// water map. The verified fraction is the ocean-only one, so this is the normal
// agreeing case, not a refusal.
g = evaluateCompositeGuard({ maskWaterFraction: 0.115, verifiedWaterFraction: 0.115, verified: true });
check("ocean-only subset applies", g.apply === true);

// Custom limit is honoured.
g = evaluateCompositeGuard({ maskWaterFraction: 0.5, verifiedWaterFraction: 0.4, verified: true, limit: 0.2 });
check("custom limit widens", g.apply === true);
check("default limit is 0.06", WATER_COMPOSITE_MASK_DELTA === 0.06);

console.log(fails.length
  ? `water-composite-smoke: ${pass} passed, ${fails.length} failed\n  ${fails.join("\n  ")}`
  : `water-composite-smoke: ${pass} passed, 0 failed`);
process.exit(fails.length ? 1 : 0);
