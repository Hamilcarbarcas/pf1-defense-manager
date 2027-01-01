// Items and actors from the Foundry v13 version: what moves to PF1's own fields, what stays, and what is only reported.
import assert from "node:assert/strict";
import { test } from "node:test";

const ID = "pf1-defense-manager";
const DELETE = Symbol("delete");
const settings = new Map();
globalThis._del = DELETE;
globalThis.Hooks = { on() {}, once() {}, off() {}, call: () => true, callAll() {} };
globalThis.foundry = { utils: { deepClone: structuredClone } };
globalThis.pf1 = { registry: { conditions: new Map() }, config: {} };
globalThis.game = {
  user: { isGM: true }, actors: [], scenes: [], packs: [], items: [],
  settings: { get: (_, key) => settings.get(key) ?? false, set: (_, key, value) => settings.set(key, value) },
  i18n: { localize: (key) => key },
};
console.table = () => {};
const { itemUpdate, migrateDefenses } = await import("../../src/scripts/migrate.mjs");

const item = (entries, system = {}) => {
  const source = { dr: [], eres: [], di: [], dv: [], ci: [], ...system };
  const flags = { [ID]: { defenses: JSON.stringify(entries) } };
  return { id: "item1", type: "buff", system: { ...source, schema: { fields: source } }, _source: { system: source, flags }, flags, getFlag: (scope, key) => flags[scope]?.[key] };
};
const actor = (name, traits, items = []) => ({
  id: name, name, type: "npc", items, flags: {}, updates: [], _source: { system: { traits } }, system: { traits }, getFlag() {},
  async update(data) { this.updates.push(data); },
  async updateEmbeddedDocuments(_, data) { this.updates.push(...data); },
});

test("plain entries join what the item already has, 'and' as separate rows", () => {
  const update = itemUpdate(item([
    { id: "a", category: "dr", amount: "10", types: ["magic", "silver"], operator: false },
    { id: "b", category: "dr", amount: "5", types: ["good", "silver"], operator: true },
    { id: "c", category: "eres", amount: "5", types: ["fire", ""] },
    { id: "d", category: "di", types: ["cold", ""] },
  ], { di: ["cold", "acid"], eres: [{ formula: "5", types: ["cold"] }] }));
  assert.deepEqual(update["system.dr"], [{ formula: "10", types: ["magic"] }, { formula: "10", types: ["silver"] }, { formula: "5", types: ["good", "silver"] }]);
  assert.deepEqual(update["system.eres"], [{ formula: "5", types: ["cold"] }, { formula: "5", types: ["fire"] }]);
  assert.deepEqual(update["system.di"], ["cold", "acid"]);
  assert.equal(update[`flags.${ID}.defenses`], DELETE);
});

test("what PF1 can't hold, and entries another module marked, stay as they are", () => {
  const stay = [
    { id: "a", category: "eres", amount: "5", types: ["fire", ""], stacking: true },
    { id: "b", category: "di", types: ["fire", ""], enabled: false },
    { id: "c", category: "eres", amount: "5", types: ["fire", "cold"] },
    { id: "d", category: "temphp", amount: "10" },
    { id: "e", category: "di", types: ["fire", ""], someModule: true },
  ];
  assert.equal(itemUpdate(item(stay)), null);
  const update = itemUpdate(item([...stay, { id: "f", category: "di", types: ["acid", ""] }]));
  assert.deepEqual(JSON.parse(update[`flags.${ID}.defenses`]), stay);
  assert.equal(itemUpdate(item([])), null);
});

test("stored totals go only from actors with entries; typed ones are reported, a dry run writes nothing", async () => {
  const total = { dr: [{ formula: "10", types: ["magic"] }], hardness: 5 };
  const granted = actor("Granted", total, [item([{ id: "a", category: "dr", amount: "10", types: ["magic", ""] }])]);
  const typed = actor("Typed", total);
  game.actors = [granted, typed];
  const changes = (rows) => rows.filter((row) => row.document.startsWith("Actor")).map((row) => `${row.document} ${row.change}`);
  const expected = ["Actor: Granted cleared stored totals", "Actor: Granted moved entries to PF1's fields", "Actor: Typed check"];

  assert.deepEqual(changes(await migrateDefenses()), expected);
  assert.deepEqual([...granted.updates, ...typed.updates], []);

  assert.deepEqual(changes(await migrateDefenses({ dryRun: false })), expected);
  assert.deepEqual(granted.updates[0], { "system.traits.dr": [], "system.traits.hardness": 0 });
  assert.equal(granted.updates[1]["system.dr"].length, 1);
  assert.deepEqual(typed.updates, []);
});

test("a world already moved is left alone", async () => {
  settings.set("stored-defenses-migrated", true);
  const later = actor("Later", { dr: [{ formula: "5", types: [] }] }, [item([{ id: "a", category: "di", types: ["fire", ""] }])]);
  game.actors = [later];
  assert.deepEqual(await migrateDefenses({ dryRun: false }), []);
  assert.deepEqual(later.updates, []);
});
