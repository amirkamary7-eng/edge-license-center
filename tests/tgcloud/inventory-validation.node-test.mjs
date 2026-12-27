import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { shouldFailClosedOnModuleInventory } from "../../scripts/tgcloud/inventory-validation.js";

test("workflow imports and applies the shared module-inventory gate", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/tgcloud-remote-inventory.yml", import.meta.url), "utf8");
  assert.match(workflow, /import \{ shouldFailClosedOnModuleInventory \} from "\.\/scripts\/tgcloud\/inventory-validation\.js"/);
  assert.match(workflow, /shouldFailClosedOnModuleInventory\(modInv\)\s*\|\|/);
});

test("valid inventory with zero skipped entries does not fail this gate", () => {
  assert.equal(shouldFailClosedOnModuleInventory({ skippedInvalidNames: 0 }), false);
});

test("a non-string root module entry fails closed", () => {
  const inventory = { skippedInvalidNames: 1, wrapperDiagnostics: { skippedUnrelated: 1 } };
  assert.equal(shouldFailClosedOnModuleInventory(inventory), true);
});

test("invalid entries in tasks scope fail closed", () => {
  assert.equal(shouldFailClosedOnModuleInventory({ skippedInvalidNames: 1 }), true);
});

test("missing, malformed, or negative skipped-entry counts fail closed", () => {
  assert.equal(shouldFailClosedOnModuleInventory({}), true);
  assert.equal(shouldFailClosedOnModuleInventory({ skippedInvalidNames: -1 }), true);
  assert.equal(shouldFailClosedOnModuleInventory(null), true);
});
