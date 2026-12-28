import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import {
  classifyHttpOrEnvelopeError,
  collectRemoteModuleNamesFromMap,
  evaluateRemoteInventoryState,
  httpGetJsonStrict,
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
  assert.equal(classifyHttpOrEnvelopeError(404, { description: "unknown_method: tasks unsupported" }, "", true).errCat, "HTTP_ERROR");
  assert.equal(classifyHttpOrEnvelopeError(404, { error_type: "UNKNOWN_METHOD" }, "", true).errCat, "UNSUPPORTED_TASKS_API");
  assert.equal(classifyHttpOrEnvelopeError(400, { description: "unknown_method" }, "", true).errCat, "UNSUPPORTED_TASKS_API");
});

test("generic HTTP and server or gateway failures never map to UNSUPPORTED_TASKS_API", () => {
  for (const status of [405, 500, 501, 502, 503, 504]) {
    assert.equal(classifyHttpOrEnvelopeError(status, { description: "Tasks API unsupported" }, "", true).errCat, "HTTP_ERROR");
  }
  assert.equal(classifyHttpOrEnvelopeError(200, { error: "gateway error" }, "", true).errCat, "HTTP_ERROR");
  assert.equal(classifyHttpOrEnvelopeError(200, { error_type: "UNKNOWN_METHOD" }, "", false).errCat, "UNKNOWN_API_ERROR");
});

test("schedule input depth 32 and node count 10000 are accepted; next values fail closed", () => {
  const makeDepth = (levels) => {
    let value = "leaf";
    for (let i = 0; i < levels; i += 1) value = { child: value };
    return value;
  };
  assert.equal(parseSchedulesFromObject({
    depth_32: { ...VALID_ENTRY, input: makeDepth(32) },
  }, TOKEN, APP_ID).parseOk, true);
  assert.equal(parseSchedulesFromObject({
    depth_33: { ...VALID_ENTRY, input: makeDepth(33) },
  }, TOKEN, APP_ID).parseOk, false);

  assert.equal(parseSchedulesFromObject({
    nodes_10000: { ...VALID_ENTRY, input: Array.from({ length: 9999 }, () => "x") },
  }, TOKEN, APP_ID).parseOk, true);
  assert.equal(parseSchedulesFromObject({
    nodes_10001: { ...VALID_ENTRY, input: Array.from({ length: 10000 }, () => "x") },
  }, TOKEN, APP_ID).parseOk, false);

  let accessed = 0;
  const wideArray = new Proxy(new Array(20000).fill("x"), {
    get(target, property, receiver) {
      if (typeof property === "string" && /^\\d+$/.test(property)) accessed += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  const shortCircuit = parseSchedulesFromObject({
    short_circuit: { ...VALID_ENTRY, input: wideArray },
  }, TOKEN, APP_ID);
  assert.equal(shortCircuit.parseOk, false);
  assert.ok(accessed <= 10000, `expected traversal to stop at the node cap, accessed ${accessed}`);
});


const VALID_CANONICAL_MODULES = {
  "tasks/tmpNonStorageP1Digest.js": "module",
  "tasks/tmpNonStorageP2Random.js": "module",
  "tasks/tmpNonStorageP5Abort.js": "module",
};
const validGet = (overrides = {}) => ({
  ok: true,
  status: 200,
  result: { revision: 7, canonical_modules: { ...VALID_CANONICAL_MODULES }, ...overrides },
});
const validTasks = (overrides = {}) => ({
  ok: true,
  status: 200,
  result: { queue: { pending: 0, running: 0 }, ...overrides },
});
const evaluate = (getRes = validGet(), tasksRes = validTasks(), flags = {}) =>
  evaluateRemoteInventoryState({ getRes: { ...getRes, ...flags.get }, tasksRes: { ...tasksRes, ...flags.tasks }, token: TOKEN, expectedAppId: APP_ID });

test("integrated evaluator preserves GET schedule priority and fails closed on invalid GET schedules", () => {
  const preferred = evaluate(
    validGet({ schedules: { from_get: {} } }),
    validTasks({ schedules: { from_tasks: {} } }),
  );
  assert.equal(preferred.failClosed, false);
  assert.equal(preferred.summary.schedules.source, "manage_get.schedules");
  assert.deepEqual(preferred.summary.schedules.names, ["from_get"]);

  const invalidGet = evaluate(
    validGet({ schedules: { broken: { enabled: "yes" } } }),
    validTasks({ schedules: { fallback: {} } }),
  );
  assert.equal(invalidGet.failClosed, true);
  assert.equal(invalidGet.summary.schedules.status, "UNKNOWN");
  assert.equal(invalidGet.summary.schedules.source, "manage_get.schedules");
});

test("integrated evaluator falls back to tasks schedules and distinguishes NOT_REPORTED", () => {
  const fallback = evaluate(validGet({ schedules: null }), validTasks({ schedules: { from_tasks: {} } }));
  assert.equal(fallback.failClosed, false);
  assert.equal(fallback.summary.schedules.status, "OK");
  assert.equal(fallback.summary.schedules.source, "manage_tasks.schedules");

  const notReported = evaluate(validGet({ schedules: undefined }), validTasks());
  assert.equal(notReported.failClosed, false);
  assert.equal(notReported.summary.schedules.status, "NOT_REPORTED");
  assert.equal(notReported.summary.schedules.source, "none");
});

test("integrated evaluator fails closed on invalid queue, unsupported classification exceptions, and generic Tasks failures", () => {
  const invalidQueue = evaluate(validGet({ schedules: {} }), validTasks({ queue: { pending: -1, running: 0 } }));
  assert.equal(invalidQueue.failClosed, true);

  const unsupported = evaluate(validGet({ schedules: null }), { ok: false, errCat: "UNSUPPORTED_TASKS_API" });
  assert.equal(unsupported.failClosed, false);
  assert.equal(unsupported.summary.schedules.status, "UNSUPPORTED_TASKS_API");

  const failedTasks = evaluate(validGet({ schedules: null }), { ok: false, errCat: "HTTP_ERROR" });
  assert.equal(failedTasks.failClosed, true);
  assert.equal(failedTasks.summary.schedules.status, "UNKNOWN");
});

test("integrated evaluator includes revision, wrapper, secret, and OSC gates", () => {
  assert.equal(evaluate(validGet({ revision: "bad" }), validTasks()).failClosed, true);
  assert.equal(evaluate({ ok: false, errCat: "NETWORK_ERROR" }, validTasks()).failClosed, true);
  assert.equal(evaluate(validGet({ schedules: {} }), validTasks(), { get: { secretLeak: true } }).failClosed, true);
  assert.equal(evaluate(validGet({ schedules: {} }), validTasks(), { tasks: { malformedOsc: true } }).failClosed, true);
});

function fakeRequestImpl({ statusCode = 200, headers = { "content-type": "application/json" }, chunks = [] }) {
  return (_options, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = statusCode;
      res.headers = headers;
      res.destroy = () => queueMicrotask(() => res.emit("close"));
      onResponse(res);
      queueMicrotask(() => {
        for (const chunk of chunks) res.emit("data", Buffer.from(chunk));
        res.emit("end");
        res.emit("close");
      });
    };
    return req;
  };
}

test("HTTP transport seam is fully offline and accepts a response exactly at maxBytes", async () => {
  const json = JSON.stringify({ ok: true, result: {} });
  const body = json + " ".repeat(128);
  const result = await httpGetJsonStrict(APP_ID, "get", TOKEN, {
    maxBytes: Buffer.byteLength(body),
    timeoutMs: 1000,
    requestImpl: fakeRequestImpl({ chunks: [body] }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.errCat, null);
});

test("HTTP transport seam rejects maxBytes plus one across multiple chunks without close-event overwrite", async () => {
  const json = JSON.stringify({ ok: true, result: {} });
  const body = json + " ".repeat(128);
  const result = await httpGetJsonStrict(APP_ID, "get", TOKEN, {
    maxBytes: Buffer.byteLength(body) - 1,
    timeoutMs: 1000,
    requestImpl: fakeRequestImpl({ chunks: [body.slice(0, 12), body.slice(12)] }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.errCat, "MAX_BUFFER_EXCEEDED");
});

test("HTTP transport seam rejects compression, redirects, invalid content type, and malformed JSON", async () => {
  const compressed = await httpGetJsonStrict(APP_ID, "get", TOKEN, {
    requestImpl: fakeRequestImpl({ headers: { "content-type": "application/json", "content-encoding": "gzip" } }),
  });
  assert.equal(compressed.errCat, "UNEXPECTED_CONTENT_ENCODING");

  const redirect = await httpGetJsonStrict(APP_ID, "get", TOKEN, {
    requestImpl: fakeRequestImpl({ statusCode: 302, headers: {}, chunks: [] }),
  });
  assert.equal(redirect.errCat, "REDIRECT_REJECTED");

  const contentType = await httpGetJsonStrict(APP_ID, "get", TOKEN, {
    requestImpl: fakeRequestImpl({ headers: { "content-type": "text/html" }, chunks: ["<html/>"] }),
  });
  assert.equal(contentType.errCat, "INVALID_CONTENT_TYPE");

  const malformed = await httpGetJsonStrict(APP_ID, "get", TOKEN, {
    requestImpl: fakeRequestImpl({ chunks: ["{not-json"] }),
  });
  assert.equal(malformed.errCat, "INVALID_JSON");
});
