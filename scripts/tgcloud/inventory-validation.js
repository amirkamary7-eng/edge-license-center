/**
 * Conservative gate for canonical module inventory.
 * Any skipped/invalid module entry makes the inventory incomplete.
 * Keep this pure so the workflow and local tests execute the same rule.
 */
export function shouldFailClosedOnModuleInventory(inventory) {
  return !inventory ||
    !Number.isInteger(inventory.skippedInvalidNames) ||
    inventory.skippedInvalidNames < 0 ||
    inventory.skippedInvalidNames > 0;
}
