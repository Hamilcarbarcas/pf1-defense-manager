/* Shared between the defense engine and the temp HP engine. */

export const MODULE_ID = "pf1-defense-manager";

/** A stored entry list: a JSON string, or the array or object early versions wrote. */
function readList(raw) {
  if (!raw) return [];
  if (typeof raw === "string") {
    try { return JSON.parse(raw); } catch { return []; }
  }
  return Array.isArray(raw) ? [...raw] : Object.values(raw);
}

export const getItemDefenses = (item) => readList(item?.flags?.[MODULE_ID]?.defenses);

export const getApiDefenses = (actor) => readList(actor?.flags?.[MODULE_ID]?.apiDefenses);

/** Entries predating the `enabled` field have no such key and are live. */
export function isEntryEnabled(entry) {
  return entry?.enabled !== false;
}

/**
 * Resolve a formula to a number with a document's roll data, read only when the formula needs it.
 * @param {string|number} formula
 * @param {Item|Actor} doc
 */
export function resolveAmount(formula, doc) {
  if (typeof formula === "number") return formula;
  const str = String(formula ?? "").trim();
  if (!str) return 0;
  const plain = Number(str);
  if (Number.isFinite(plain)) return plain;
  try {
    return pf1.dice.RollPF.safeRollSync(str, doc.getRollData(), {}, { suppressError: !doc.isOwner }).total || 0;
  } catch {
    return 0;
  }
}

/** World time a buff's tracker effect runs out; Infinity with no duration. */
export function expiryOf(item) {
  const effect = item?.system?.effect;
  const seconds = effect?.duration?.seconds;
  if (!Number.isFinite(seconds)) return Infinity;
  return (effect.start?.time ?? 0) + seconds;
}
