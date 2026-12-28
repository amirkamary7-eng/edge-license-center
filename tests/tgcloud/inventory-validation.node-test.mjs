import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  classifyHttpOrEnvelopeError,
  collectRemoteModuleNamesFromMap,
  parseSchedulesFromObject,
  parseTasksResultObject,
  summarizeSchedulesState,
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

test("missing and explicit null schedules are both reported as NOT_REPORTED", () => {
  for (const value of [undefined, null]) {
    const fromGet = parseSchedulesFromObject(value, TOKEN, APP_ID);
    const fromTasks = parseTasksResultObject({
      queue: { pending: 0, running: 0 },
      ...(value === undefined ? {} : { schedules: value }),
    }, TOKEN, APP_ID);
    assert.equal(fromGet.present, false);
    assert.equal(fromTasks.schedPresent, false);
    assert.equal(fromGet.parseOk, true);
    assert.equal(fromTasks.schedParseOk, true);
    assert.deepEqual(fromGet.names, []);
    assert.deepEqual(fromTasks.scheduleNames, []);
  }
});

test("empty schedule entries remain accepted pending an authoritative server schema", () => {
  const parsed = parseSchedulesFromObject({ legacy_or_minimal: {} }, TOKEN, APP_ID);
  assert.equal(parsed.parseOk, true);
  assert.deepEqual(parsed.names, ["legacy_or_minimal"]);
});

test("nested schedule input is recursively scanned for credential patterns and OSC", () => {
  const credential = parseSchedulesFromObject({
    nested: { ...VALID_ENTRY, input: { config: ["safe", { header: "Authorization: Bearer hidden-value" }] } },
  }, TOKEN, APP_ID);
  assert.equal(credential.secretLeak, true);

  const osc = parseSchedulesFromObject({
    nested: { ...VALID_ENTRY, input: { config: ["safe", "\u001b]0;unexpected"] } },
  }, TOKEN, APP_ID);
  assert.equal(osc.malformedOsc, true);
});

test("cyclic or excessively nested schedule input fails closed without throwing", () => {
  const cyclic = {};
  cyclic.self = cyclic;
  const parsed = parseSchedulesFromObject({
    nested: { ...VALID_ENTRY, input: cyclic },
  }, TOKEN, APP_ID);
  assert.equal(parsed.parseOk, false);
  assert.equal(parsed.skippedInvalid, 1);
});

test("null or undefined module sources are omitted for ordinary modules but unknown for task wrappers", () => {
  const inventory = collectRemoteModuleNamesFromMap({
    "README.md": null,
    "tasks/tmpNonStorageP1Digest.js": undefined,
  }, TOKEN, APP_ID);
  assert.equal(inventory.remoteDirPresent, true);
  assert.equal(inventory.skippedInvalidNames, 0);
  assert.equal(inventory.wrapperPresence["tasks/tmpNonStorageP1Digest.js"], "UNKNOWN");
  assert.equal(inventory.wrapperDiagnostics.skippedUnrelated, 1);
});

test("an unreported ordinary task source keeps the task directory uncertain", () => {
  const inventory = collectRemoteModuleNamesFromMap({ "tasks/job.js": null }, TOKEN, APP_ID);
  assert.equal(inventory.wrapperDiagnostics.tasksDirUncertain, true);
  assert.ok(Object.values(inventory.wrapperPresence).every((value) => value === "UNKNOWN"));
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

test("schedule state machine distinguishes NOT_REPORTED from an explicit empty map", () => {
  const notReportedGet = parseSchedulesFromObject(undefined, TOKEN, APP_ID);
  const notReportedTasks = parseTasksResultObject({ queue: { pending: 0, running: 0 } }, TOKEN, APP_ID);
  const notReported = summarizeSchedulesState({
    getOk: true, schedGet: notReportedGet, tasksOk: true, tasksParsed: notReportedTasks,
  });
  assert.equal(notReported.status, "NOT_REPORTED");
  assert.equal(notReported.parseOk, true);

  const emptyGet = parseSchedulesFromObject({}, TOKEN, APP_ID);
  const explicitEmpty = summarizeSchedulesState({
    getOk: true, schedGet: emptyGet, tasksOk: true, tasksParsed: notReportedTasks,
  });
  assert.equal(emptyGet.present, true);
  assert.equal(emptyGet.parseOk, true);
  assert.equal(explicitEmpty.status, "OK");
  assert.deepEqual(explicitEmpty.names, []);
  assert.equal(explicitEmpty.source, "manage_get.schedules");
});

test("schedule state machine covers tasks fallback, unsupported API, malformed data, and generic failure", () => {
  const absent = parseSchedulesFromObject(null, TOKEN, APP_ID);
  const fallbackTasks = parseTasksResultObject({
    queue: { pending: 1, running: 0 }, schedules: { from_tasks: {} },
  }, TOKEN, APP_ID);
  assert.equal(summarizeSchedulesState({
    getOk: true, schedGet: absent, tasksOk: true, tasksParsed: fallbackTasks,
  }).source, "manage_tasks.schedules");

  assert.equal(summarizeSchedulesState({
    getOk: true, schedGet: absent, tasksOk: false, tasksParsed: fallbackTasks,
    tasksError: "UNSUPPORTED_TASKS_API",
  }).status, "UNSUPPORTED_TASKS_API");

  const invalid = parseSchedulesFromObject({ broken: { enabled: "yes" } }, TOKEN, APP_ID);
  assert.equal(summarizeSchedulesState({ getOk: true, schedGet: invalid }).status, "UNKNOWN");
  assert.equal(summarizeSchedulesState({
    getOk: true, schedGet: absent, tasksOk: false, tasksParsed: fallbackTasks,
    tasksError: "HTTP_ERROR",
  }).status, "UNKNOWN");
  assert.equal(summarizeSchedulesState({ malformedOscDetected: true }).error, "MALFORMED_OSC");
});

test("UNSUPPORTED_TASKS_API requires a specific tasks capability signal", () => {
  assert.equal(classifyHttpOrEnvelopeError(200, { error_type: "UNKNOWN_METHOD" }, "", true).errCat, "UNSUPPORTED_TASKS_API");
  assert.equal(classifyHttpOrEnvelopeError(200, { description: "Tasks API is not supported" }, "", true).errCat, "UNSUPPORTED_TASKS_API");
  assert.equal(classifyHttpOrEnvelopeError(200, { error_type: "UNKNOWN_METHOD" }, "", false).errCat, "UNKNOWN_API_ERROR");
  assert.equal(classifyHttpOrEnvelopeError(404, { description: "Not found" }, "", true).errCat, "HTTP_ERROR");
});

test("generic HTTP and server or gateway failures never map to UNSUPPORTED_TASKS_API", () => {
  for (const status of [405, 500, 501, 502, 503, 504]) {
    assert.equal(classifyHttpOrEnvelopeError(status, { description: "Tasks API unsupported" }, "", true).errCat, "HTTP_ERROR");
  }
  assert.equal(classifyHttpOrEnvelopeError(200, { error: "gateway error" }, "", true).errCat, "UNKNOWN_API_ERROR");
  assert.equal(classifyHttpOrEnvelopeError(200, { error_type: "UNKNOWN_METHOD" }, "", false).errCat, "UNKNOWN_API_ERROR");
});

test("schedule input depth and node limits are independently enforced", () => {
  let deep = "leaf";
  for (let i = 0; i < 34; i += 1) deep = { child: deep };
  const depthResult = parseSchedulesFromObject({
    too_deep: { ...VALID_ENTRY, input: deep },
  }, TOKEN, APP_ID);
  assert.equal(depthResult.parseOk, false);

  const wide = Array.from({ length: 10001 }, () => "x");
  const nodeResult = parseSchedulesFromObject({
    too_wide: { ...VALID_ENTRY, input: wide },
  }, TOKEN, APP_ID);
  assert.equal(nodeResult.parseOk, false);
});
