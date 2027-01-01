# Tests

```sh
node ../../tools/test-kit/run.mjs pf1-defense-manager   # Node tests, from this module's folder
cd ../../tools/quench && node run.mjs quench-tests.mod.pf1-defense-manager --modules ours --name pf1-defense-manager   # in a live world
```

| File | Covers |
| --- | --- |
| `migrate.test.mjs` | Defenses stored by the Foundry v13 version: what moves, what stays, what is only reported |
| `tools/quench/module/mods/pf1-defense-manager.mjs` | Granted defenses in the actor and in the damage window, overrides, limits, and temporary hit points |
