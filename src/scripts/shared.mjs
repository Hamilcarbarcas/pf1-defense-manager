/* Shared between the defense engine and the temp HP engine. */

export const MODULE_ID = "pf1-defense-manager";

export function getItemDefenses(item) {
  const raw = item.getFlag(MODULE_ID, "defenses");
  if (!raw) return [];
  if (typeof raw === "string") {
    try { return JSON.parse(raw); } catch { return []; }
  }
  // Legacy: migrate old array/object format
  return Array.isArray(raw) ? [...raw] : Object.values(raw);
}

/** Entries predating the `enabled` field have no such key and are live. */
export function isEntryEnabled(entry) {
  return entry?.enabled !== false;
}

/** Resolve a formula string to a number against the given roll data. */
export function resolveAmount(formula, rollData) {
  if (typeof formula === "number") return formula;
  const str = String(formula ?? "0").trim();
  if (!str) return 0;
  try {
    return pf1.dice.RollPF.safeRollSync(str, rollData).total;
  } catch {
    return Number(str) || 0;
  }
}

/** World time a buff's tracker effect runs out; Infinity with no duration. */
export function expiryOf(item) {
  const d = item?.effect?.duration;
  if (!d?.seconds) return Infinity;
  return (Number(d.startTime) || 0) + d.seconds;
}
