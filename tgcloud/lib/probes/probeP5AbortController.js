/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Pure Non-Storage Cloud Runtime Probe — P5: `AbortController` / `AbortSignal`
 * (`tgcloud/lib/probes/probeP5AbortController.js`)
 *
 * Isolation guarantees:
 * - ZERO imports (no sdk, sdk/db, sdk/kv, sdk/fetch, sdk/tasks, schema.js, or project modules).
 * - ZERO database, KV, cache, task, schedule, network, or timer usage.
 * - ZERO access to commercial, trial, license, payment, owner, or secret state.
 * - Local-only signal semantics check; does NOT prove `sdk/fetch` cancellation or isolate timeouts.
 * - Does NOT replace `probeP5FencingPolicies.js` (SQLite DB-writing probe).
 *
 * Entrypoint note (`@tgcloud/cli@0.3.0`):
 * - Exports both `runProbeP5AbortController` and `export default async function (input, ctx)`.
 * - `tgcloud/lib/` has `runnable: false` in `@tgcloud/cli@0.3.0`, so direct
 *   `tgcloud run lib/probes/probeP5AbortController` is rejected by the CLI unless invoked
 *   from an approved runnable wrapper under `tgcloud/tasks/` or `tgcloud/endpoints/`.
 */

const SYNTHETIC_ABORT_REASON = 'EDGE_NON_STORAGE_ABORT_PROBE';
const SYNTHETIC_SECOND_ABORT_REASON = 'EDGE_SECOND_ABORT_IGNORED';

function isPlainEmptyInput(input) {
  if (input === undefined) return true;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.keys(input).length === 0;
}

function safeErrorName(err) {
  const raw = err && typeof err === 'object' && typeof err.name === 'string' ? err.name : 'Error';
  return /^[A-Za-z0-9_]{1,64}$/.test(raw) ? raw : 'Error';
}

export async function runProbeP5AbortController(input = {}, _ctx = {}) {
  const baseResult = {
    probe: 'P5',
    kind: 'non_storage_abort_controller',
    controllerAvailable: false,
    signalAvailable: false,
    abortSignalTimeoutAvailable: false,
    signalInstanceValid: false,
    initialAbortedFalse: false,
    listenerApisAvailable: false,
    listenerInvokedOnce: false,
    eventTypeMatched: false,
    eventTargetMatched: false,
    abortedInsideListener: false,
    abortedAfterAbort: false,
    reasonSupported: false,
    reasonMatched: false,
    secondAbortIgnored: false,
    timeoutGuaranteed: false,
    note: 'Local AbortController/AbortSignal semantics only; does NOT prove sdk/fetch signal support or platform timeout cancellation.',
  };

  if (!isPlainEmptyInput(input)) {
    return {
      ...baseResult,
      passed: false,
      status: 'FAIL',
      errorCode: 'INVALID_INPUT',
    };
  }

  const ControllerCtor = globalThis.AbortController;
  const SignalCtor = globalThis.AbortSignal;
  const controllerAvailable = typeof ControllerCtor === 'function';
  const signalAvailable = typeof SignalCtor === 'function';
  const abortSignalTimeoutAvailable =
    signalAvailable && typeof SignalCtor.timeout === 'function';

  if (!controllerAvailable || !signalAvailable) {
    return {
      ...baseResult,
      controllerAvailable,
      signalAvailable,
      abortSignalTimeoutAvailable,
      passed: false,
      status: 'FAIL',
      errorCode: !controllerAvailable
        ? 'ABORT_CONTROLLER_UNAVAILABLE'
        : 'ABORT_SIGNAL_UNAVAILABLE',
    };
  }

  let signal = null;
  let listener = null;
  try {
    const controller = new ControllerCtor();
    signal = controller.signal;
    const signalInstanceValid = signal instanceof SignalCtor;
    const initialAbortedFalse = Boolean(signal) && signal.aborted === false;
    const listenerApisAvailable =
      Boolean(signal) &&
      typeof signal.addEventListener === 'function' &&
      typeof signal.removeEventListener === 'function';

    let listenerCallCount = 0;
    let eventTypeMatched = false;
    let eventTargetMatched = false;
    let abortedInsideListener = false;

    if (listenerApisAvailable) {
      listener = (event) => {
        listenerCallCount += 1;
        eventTypeMatched = event?.type === 'abort';
        eventTargetMatched = event?.target === signal;
        abortedInsideListener = signal.aborted === true;
      };
      signal.addEventListener('abort', listener);
    }

    controller.abort(SYNTHETIC_ABORT_REASON);

    const abortedAfterAbort = Boolean(signal) && signal.aborted === true;
    const reasonSupported = Boolean(signal) && 'reason' in signal;
    const reasonMatched = reasonSupported && signal.reason === SYNTHETIC_ABORT_REASON;

    controller.abort(SYNTHETIC_SECOND_ABORT_REASON);

    const listenerInvokedOnce = listenerCallCount === 1;
    const secondAbortIgnored =
      Boolean(signal) &&
      signal.aborted === true &&
      listenerCallCount === 1 &&
      (!reasonSupported || signal.reason === SYNTHETIC_ABORT_REASON);

    const passed =
      signalInstanceValid &&
      initialAbortedFalse &&
      listenerApisAvailable &&
      listenerInvokedOnce &&
      eventTypeMatched &&
      eventTargetMatched &&
      abortedInsideListener &&
      abortedAfterAbort &&
      reasonMatched &&
      secondAbortIgnored;

    return {
      ...baseResult,
      controllerAvailable,
      signalAvailable,
      abortSignalTimeoutAvailable,
      signalInstanceValid,
      initialAbortedFalse,
      listenerApisAvailable,
      listenerInvokedOnce,
      eventTypeMatched,
      eventTargetMatched,
      abortedInsideListener,
      abortedAfterAbort,
      reasonSupported,
      reasonMatched,
      secondAbortIgnored,
      passed,
      status: passed ? 'PASS' : 'FAIL',
      errorCode: passed ? null : 'ABORT_CONTROLLER_CHECK_FAILED',
    };
  } catch (err) {
    return {
      ...baseResult,
      controllerAvailable,
      signalAvailable,
      abortSignalTimeoutAvailable,
      passed: false,
      status: 'FAIL',
      errorCode: 'ABORT_CONTROLLER_ERROR',
      errorName: safeErrorName(err),
    };
  } finally {
    if (signal && listener && typeof signal.removeEventListener === 'function') {
      try {
        signal.removeEventListener('abort', listener);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export default async function probeP5AbortController(input = {}, ctx = {}) {
  return runProbeP5AbortController(input, ctx);
}
