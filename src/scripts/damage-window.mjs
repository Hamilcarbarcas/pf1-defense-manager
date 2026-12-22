/* ============================================================
 * PF1's damage math. DESIGN.md §4
 *
 * Swaps in the rows for conditional and limited entries, and
 * spends limited ones first.
 * ============================================================ */

import { perHitDefenses } from "./engine.mjs";
import { processWithPools } from "./per-hit.mjs";
import { MODULE_ID } from "./shared.mjs";

/** Extend PF1's damage window. Call once, at `init`. */
export function extendDamageWindow() {
  const proto = pf1.applications.ApplyDamage.prototype;

  const getResistances = proto.getResistances;
  proto.getResistances = function (actor, resistanceType = "dr", defs) {
    let rows = null;
    try {
      rows = perHitDefenses(actor, this.options?.action ?? null, resistanceType === "dr" ? "dr" : "eres");
    } catch (err) {
      console.error(`${MODULE_ID} | per-hit defenses failed; using the actor's own`, err);
    }
    if (!rows) return getResistances.call(this, actor, resistanceType, defs);

    // The tags on our rows survive PF1's copy of them.
    const enriched = getResistances.call(this, actor, resistanceType, { ...(defs ?? actor.getDefenses()), [resistanceType]: rows });
    for (const row of enriched) {
      if (row.dmNote) row.label = `${row.label} (${row.dmNote})`;
      // §4.2: no attack to judge; the GM can tick it.
      if (row.dmOff) {
        row.active = false;
        row.disabled = false;
      }
    }
    return enriched;
  };

  const processReductions = proto._processReductions;
  proto._processReductions = function (target, instances, reductions, dr) {
    const active = (reductions ?? []).filter((r) => r?.active && (r.value ?? 0) > 0);
    if (active.some((r) => r.dmPool)) return processWithPools(this, target, instances, active, dr);
    // PF1 lets DR the attack overcame raise the most a hit can lose to DR. §4.9
    return processReductions.call(this, target, instances, dr ? active : reductions, dr);
  };
}
