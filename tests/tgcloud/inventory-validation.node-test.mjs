import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  collectRemoteModuleNamesFromMap,
  parseSchedulesFromObject,
  parseTasksResultObject,
} from "../../scripts/tgcloud/remote-inventory.js";
import { shouldFailClosedOnModuleInventory } from "../../scripts/tgcloud/inventory-validation.js";

const APP_ID = "app123";
const TOKEN = "app123:secret-value";
const VALID_ENTRY = {
  task: "tasks/example.js",
  cron: "0 * * * *",
  enabled: true,
  running: false,
  paused: false,
  next_run: 1760000000,
};

test("workflow delegates to the extracted collector module", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/tgcloud-remote-inventory.yml", import.meta.url), "utf8");
  assert.match(workflow, /node scripts\/tgcloud\/remote-inventory\.js/);
  assert.doesNotMatch(workflow, /node --input-type=module -e/);
});

test("valid inventory with zero skipped entries does not fail the module gate", () => {
  assert.equal(shouldFailClosedOnModuleInventory({ skippedInvalidNames: 0 }), false);
});

test("missing, malformed, or negative skipped-entry counts fail closed", () => {
  assert.equal(shouldFailClosedOnModuleInventory({}), true);
  assert.equal(shouldFailClosedOnModuleInventory({ skippedInvalidNames: -1 }), true);
  assert.equal(shouldFailClosedOnModuleInventory(null), true);
});

test("GET and tasks schedule parsers accept the same valid entry schema", () => {
  const schedules = { hourly_digest: { ...VALID_ENTRY } };
  const fromGet = parseSchedulesFromObject(schedules, TOKEN, APP_ID);
  const fromTasks = parseTasksResultObject({
    queue: { pending: 0, running: 1 },
    schedules,
  }, TOKEN, APP_ID);

  assert.equal(fromGet.parseOk, true);
  assert.deepEqual(fromGet.names, ["hourly_digest"]);
  assert.equal(fromTasks.schedParseOk, true);
  assert.deepEqual(fromTasks.scheduleNames, fromGet.names);
  assert.equal(fromTasks.queueOk, true);
});

test("GET and tasks schedule parsers both reject malformed typed fields", () => {
  const schedules = { hourly_digest: { ...VALID_ENTRY, enabled: "yes", next_run: "later" } };
  const fromGet = parseSchedulesFromObject(schedules, TOKEN, APP_ID);
  const fromTasks = parseTasksResultObject({
    queue: { pending: 0, running: 0 },
    schedules,
  }, TOKEN, APP_ID);

  assert.equal(fromGet.parseOk, false);
  assert.equal(fromGet.skippedInvalid, 1);
  assert.equal(fromTasks.schedParseOk, false);
  assert.equal(fromTasks.skippedInvalid, fromGet.skippedInvalid);
});

test("missing and explicit null schedules have consistent fail-closed semantics", () => {
  const getMissing = parseSchedulesFromObject(undefined, TOKEN, APP_ID);
  const tasksMissing = parseTasksResultObject({ queue: { pending: 0, running: 0 } }, TOKEN, APP_ID);
  const getNull = parseSchedulesFromObject(null, TOKEN, APP_ID);
  const tasksNull = parseTasksResultObject({ queue: { pending: 0, running: 0 }, schedules: null }, TOKEN, APP_ID);

  assert.equal(getMissing.present, false);
  assert.equal(tasksMissing.schedPresent, false);
  assert.equal(getMissing.parseOk, true);
  assert.equal(tasksMissing.schedParseOk, true);
  assert.equal(getNull.present, true);
  assert.equal(tasksNull.schedPresent, true);
  assert.equal(getNull.parseOk, false);
  assert.equal(tasksNull.schedParseOk, false);
});

test("credential-bearing schedule fields are detected on both API paths", () => {
  const schedules = { hourly_digest: { ...VALID_ENTRY, task: `run-${TOKEN}` } };
  const fromGet = parseSchedulesFromObject(schedules, TOKEN, APP_ID);
  const fromTasks = parseTasksResultObject({
    queue: { pending: 0, running: 0 },
    schedules,
  }, TOKEN, APP_ID);

  assert.equal(fromGet.secretLeak, true);
  assert.equal(fromTasks.secretLeak, true);
});

test("symlink count remains unknown when the source does not expose symlink metadata", () => {
  const inventory = collectRemoteModuleNamesFromMap({}, TOKEN, APP_ID);
  assert.equal(inventory.remoteDirPresent, true);
  assert.equal(inventory.skippedSymlinks, null);
});

test("a non-string root module entry is counted and fails closed by the real collector", () => {
  const inventory = collectRemoteModuleNamesFromMap({ "README.md": 7 }, TOKEN, APP_ID);
  assert.equal(inventory.skippedInvalidNames, 1);
  assert.equal(shouldFailClosedOnModuleInventory(inventory), true);
});

test("invalid entries in tasks scope are counted and fail closed by the real collector", () => {
  const inventory = collectRemoteModuleNamesFromMap({ "tasks/job.js": 7 }, TOKEN, APP_ID);
  assert.equal(inventory.skippedInvalidNames, 1);
  assert.equal(inventory.wrapperDiagnostics.tasksDirUncertain, true);
  assert.equal(shouldFailClosedOnModuleInventory(inventory), true);
});
