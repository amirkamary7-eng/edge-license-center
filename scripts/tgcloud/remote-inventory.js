import https from "node:https";
import crypto from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { shouldFailClosedOnModuleInventory } from "./inventory-validation.js";

const API_HOST = "cloud.telegram.org";
const API_PORT = 443;
const HTTP_TIMEOUT_MS = 30000;
// Provisional fail-closed response cap (unverified against live /manage/get bundle size).
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

const SAFE_REL_PATH_RE = /^[A-Za-z0-9._/-]{1,160}$/;
const SAFE_SCHED_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET_LEAK_RE = /app\d+:[A-Za-z0-9._-]{4,}|Authorization\s*:|Bearer\s+\S+|github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9]+|tgc_[A-Za-z0-9_-]+/i;
const ALLOWED_TOP_DIRS = new Set(["tasks", "endpoints", "handlers", "lib"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const MALFORMED_OSC_RE = /\x1b\]|\x9d/;
const TARGET_WRAPPERS = [
  "tasks/tmpNonStorageP1Digest.js",
  "tasks/tmpNonStorageP2Random.js",
  "tasks/tmpNonStorageP5Abort.js",
];
const KNOWN_GET_RESULT_KEYS = [
  "revision",
  "canonical_modules",
  "modules",
  "files",
  "schedules",
  "meta",
  "version",
];
const KNOWN_GET_RESULT_KEY_SET = new Set(KNOWN_GET_RESULT_KEYS);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function stripAnsi(s) {
  return String(s || "")
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c\x9d\r\n]*(?:\x07|\x1b\\|\x9c)/g, "")
    .replace(/(?:\x1b\[|\x9b)[0-9;?]*[ -/]*[@-~]/g, "");
}

function detectSecretLeak(text, token, expectedAppId) {
  const s = String(text || "");
  if (token && s.includes(token)) return true;
  if (expectedAppId && s.includes(expectedAppId)) return true;
  return SECRET_LEAK_RE.test(s);
}

function detectExactCredentialLeak(text, token, expectedAppId) {
  const s = String(text || "");
  if (token && s.includes(token)) return true;
  if (expectedAppId && s.includes(expectedAppId)) return true;
  return false;
}

function scanHeaders(headers, token, expectedAppId) {
  let secretLeak = false;
  let malformedOsc = false;
  if (!headers || typeof headers !== "object") return { secretLeak, malformedOsc };
  for (const k of Object.keys(headers)) {
    const strippedName = stripAnsi(k);
    if (detectSecretLeak(k, token, expectedAppId) || detectSecretLeak(strippedName, token, expectedAppId)) {
      secretLeak = true;
    }
    if (MALFORMED_OSC_RE.test(strippedName)) {
      malformedOsc = true;
    }
    const rawVal = headers[k];
    const vals = Array.isArray(rawVal) ? rawVal : [rawVal];
    for (const item of vals) {
      const s = String(item ?? "");
      const stripped = stripAnsi(s);
      if (detectSecretLeak(s, token, expectedAppId) || detectSecretLeak(stripped, token, expectedAppId)) {
        secretLeak = true;
      }
      if (MALFORMED_OSC_RE.test(stripped)) {
        malformedOsc = true;
      }
    }
  }
  return { secretLeak, malformedOsc };
}

function classifyHttpOrEnvelopeError(status, envelope, rawText, allowUnsupportedTasks = false) {
  const strippedText = stripAnsi(rawText);
  const hasMalOsc = MALFORMED_OSC_RE.test(strippedText);
  const parts = [strippedText];
  let errType = "";
  if (isPlainObject(envelope)) {
    if (typeof envelope.description === "string") parts.push(stripAnsi(envelope.description));
    if (typeof envelope.error === "string") parts.push(stripAnsi(envelope.error));
    if (typeof envelope.error_type === "string") {
      errType = envelope.error_type.trim().toUpperCase();
      parts.push(stripAnsi(envelope.error_type));
    }
  }
  const combined = parts.join("\n");
  const anyMalOsc = hasMalOsc || MALFORMED_OSC_RE.test(combined);

  if (status === 401 || /(?:^|\b)401\b|invalid or expired|unauthorized/i.test(combined)) return { errCat: "AUTH_401", malformedOsc: anyMalOsc };
  if (status === 403 || /(?:^|\b)403\b|forbidden/i.test(combined)) return { errCat: "AUTH_403", malformedOsc: anyMalOsc };
  if (/invalid response from server|not json|invalid response format/i.test(combined)) return { errCat: "INVALID_JSON", malformedOsc: anyMalOsc };
  if (/could not reach|fetch failed|enotfound|econnrefused|econnreset|etimedout|network error/i.test(combined)) return { errCat: "NETWORK_ERROR", malformedOsc: anyMalOsc };
  // Strict policy: HTTP 405/500/501/502/503/504 and other non-400/404 HTTP errors NEVER map to UNSUPPORTED_TASKS_API.
  if (
    status === 405 || status === 500 || status === 501 || status === 502 || status === 503 || status === 504 ||
    (status >= 400 && status !== 400 && status !== 404) ||
    /\b(?:405|500|501|502|503|504)\b|\bhttp\s+(?:40[0235-9]|4[1-9]\d|5\d{2})\b|\bserver error\b|\b(?:proxy|gateway)\b|\bbad gateway\b|\bgateway timeout\b/i.test(combined)
  ) {
    return { errCat: "HTTP_ERROR", malformedOsc: anyMalOsc };
  }
  if (
    allowUnsupportedTasks &&
    !anyMalOsc &&
    (
      errType === "UNKNOWN_METHOD" ||
      /\bunknown_method\b|\bdoes not support tasks\b|\btasks(?:\s+api|\s+endpoint|\s+method)?\s+(?:is\s+)?(?:not\s+supported|unsupported)\b|\bunsupported\s+tasks(?:\s+api|\s+endpoint|\s+method)?\b/i.test(combined)
    )
  ) {
    return { errCat: "UNSUPPORTED_TASKS_API", malformedOsc: anyMalOsc };
  }
  if (status === 404 || /\bhttp\s+404\b|\b404\b/i.test(combined)) return { errCat: "HTTP_ERROR", malformedOsc: anyMalOsc };
  return { errCat: "UNKNOWN_API_ERROR", malformedOsc: anyMalOsc };
}

function httpGetJsonStrict(expectedAppId, endpointName, token, { maxBytes = MAX_RESPONSE_BYTES, timeoutMs = HTTP_TIMEOUT_MS } = {}) {
  if (!/^app[0-9]+$/.test(expectedAppId) || (endpointName !== "get" && endpointName !== "tasks")) {
    return Promise.resolve({ ok: false, errCat: "INVALID_PATH", status: null, result: null, secretLeak: false, malformedOsc: false });
  }
  const apiPath = `/${expectedAppId}/manage/${endpointName}`;
  if (!/^\/app[0-9]+\/manage\/(?:get|tasks)$/.test(apiPath)) {
    return Promise.resolve({ ok: false, errCat: "INVALID_PATH", status: null, result: null, secretLeak: false, malformedOsc: false });
  }
  const allowUnsupportedTasks = endpointName === "tasks";

  return new Promise((resolve) => {
    let settled = false;
    let secretLeak = false;
    let malformedOsc = false;
    let ended = false;
    let activeRes = null;
    let req = null;

    const deadlineTimer = setTimeout(() => {
      if (activeRes) activeRes.destroy();
      if (req) req.destroy();
      finish({ ok: false, errCat: "TIMEOUT", status: null, result: null });
    }, timeoutMs);
    if (typeof deadlineTimer.unref === "function") deadlineTimer.unref();

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      resolve({ ...payload, secretLeak, malformedOsc });
    };

    try {
      req = https.request(
        {
          protocol: "https:",
          hostname: API_HOST,
          port: API_PORT,
          path: apiPath,
          method: "GET",
          rejectUnauthorized: true,
          timeout: timeoutMs,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Content-Type": "application/json",
            "Accept-Encoding": "identity",
          },
        },
        (res) => {
          activeRes = res;
          const status = Number.isInteger(res.statusCode) ? res.statusCode : 0;
          const hdrScan = scanHeaders(res.headers, token, expectedAppId);
          if (hdrScan.secretLeak) secretLeak = true;
          if (hdrScan.malformedOsc) malformedOsc = true;

          // Reject all 3xx redirects; never follow and never forward Authorization.
          if (status >= 300 && status < 400) {
            res.destroy();
            return finish({ ok: false, errCat: "REDIRECT_REJECTED", status, result: null });
          }

          // Reject unexpected content encoding before buffering body.
          const contentEncoding = String(res.headers["content-encoding"] || "").trim().toLowerCase();
          if (contentEncoding && contentEncoding !== "identity") {
            res.destroy();
            return finish({ ok: false, errCat: "UNEXPECTED_CONTENT_ENCODING", status, result: null });
          }

          const chunks = [];
          let total = 0;

          res.on("data", (chunk) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
              res.destroy();
              return finish({ ok: false, errCat: "MAX_BUFFER_EXCEEDED", status, result: null });
            }
            chunks.push(buf);
          });

          res.on("aborted", () => {
            if (!ended) finish({ ok: false, errCat: "NETWORK_ERROR", status, result: null });
          });

          res.on("error", () => {
            finish({ ok: false, errCat: "NETWORK_ERROR", status, result: null });
          });

          res.on("close", () => {
            if (!ended) finish({ ok: false, errCat: "NETWORK_ERROR", status, result: null });
          });

          res.on("end", () => {
            ended = true;
            if (settled) return;
            const rawBody = Buffer.concat(chunks).toString("utf8");
            const contentType = String(res.headers["content-type"] || "");
            const isJsonCt = /^application\/json(?:\s*;|$)/i.test(contentType);

            const scanErrorBody = (text) => {
              const stripped = stripAnsi(text);
              if (detectSecretLeak(text, token, expectedAppId) || detectSecretLeak(stripped, token, expectedAppId)) {
                secretLeak = true;
              }
              if (MALFORMED_OSC_RE.test(stripped)) malformedOsc = true;
            };

            // Non-2xx HTTP status validation before accepting JSON.
            if (status < 200 || status >= 300) {
              scanErrorBody(rawBody);
              let parsedErr = null;
              if (isJsonCt && rawBody) {
                try {
                  const candidate = JSON.parse(rawBody);
                  if (isPlainObject(candidate)) parsedErr = candidate;
                } catch {
                  parsedErr = null;
                }
              }
              const cls = classifyHttpOrEnvelopeError(status, parsedErr, rawBody, allowUnsupportedTasks);
              if (cls.malformedOsc) malformedOsc = true;
              return finish({ ok: false, errCat: cls.errCat, status, result: null });
            }

            if (!isJsonCt) {
              scanErrorBody(rawBody);
              return finish({ ok: false, errCat: "INVALID_CONTENT_TYPE", status, result: null });
            }

            let data;
            try {
              data = JSON.parse(rawBody);
            } catch {
              scanErrorBody(rawBody);
              return finish({ ok: false, errCat: "INVALID_JSON", status, result: null });
            }

            if (!isPlainObject(data) || typeof data.ok !== "boolean") {
              scanErrorBody(rawBody);
              return finish({ ok: false, errCat: "INVALID_ENVELOPE", status, result: null });
            }

            if (!data.ok) {
              scanErrorBody(rawBody);
              const cls = classifyHttpOrEnvelopeError(status, data, rawBody, allowUnsupportedTasks);
              if (cls.malformedOsc) malformedOsc = true;
              return finish({ ok: false, errCat: cls.errCat, status, result: null });
            }

            if (!isPlainObject(data.result)) {
              scanErrorBody(rawBody);
              return finish({ ok: false, errCat: "INVALID_ENVELOPE", status, result: null });
            }

            // For valid /manage/get responses, scan rawBody for exact credentials only
            // so legitimate source keywords (e.g. "Authorization:" / "Bearer ") do not false-positive.
            if (endpointName === "get") {
              if (detectExactCredentialLeak(rawBody, token, expectedAppId)) {
                secretLeak = true;
              }
            } else {
              scanErrorBody(rawBody);
            }

            return finish({ ok: true, errCat: null, status, result: data.result });
          });
        }
      );

      req.on("timeout", () => {
        req.destroy();
        finish({ ok: false, errCat: "TIMEOUT", status: null, result: null });
      });
      req.on("error", () => {
        finish({ ok: false, errCat: "NETWORK_ERROR", status: null, result: null });
      });
      req.end();
    } catch {
      finish({ ok: false, errCat: "NETWORK_ERROR", status: null, result: null });
    }
  });
}

function normalizeStemForWrapperMatch(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const TARGET_WRAPPER_STEMS = TARGET_WRAPPERS.map((w) => {
  const base = w.split("/").pop() || w;
  return {
    wrapper: w,
    stem: normalizeStemForWrapperMatch(base.replace(/\.js$/i, "")),
    relStem: normalizeStemForWrapperMatch(w.replace(/\.js$/i, "")),
  };
});

function matchWrapperCandidates(rawPath) {
  const rawNorm = String(rawPath || "").replace(/\\/g, "/");
  const rawBase = rawNorm.split("/").pop() || "";
  const baseNoExt = rawBase.replace(/\.js\s*$/i, "");
  const baseStem = normalizeStemForWrapperMatch(baseNoExt);
  const fullStem = normalizeStemForWrapperMatch(rawNorm.replace(/\.js\s*$/i, ""));
  const hits = [];
  for (const entry of TARGET_WRAPPER_STEMS) {
    if (
      rawNorm.toLowerCase() === entry.wrapper.toLowerCase() ||
      (baseStem && baseStem === entry.stem) ||
      (fullStem && fullStem === entry.relStem) ||
      (baseStem && baseStem.startsWith(entry.stem))
    ) {
      hits.push(entry.wrapper);
    }
  }
  return hits;
}

function parseRevisionFromObject(result) {
  if (!isPlainObject(result)) {
    return { parseOk: false, error: "STATE_INVALID_SHAPE", revision: null };
  }
  const rev = result.revision;
  if (rev === null || rev === undefined) {
    return { parseOk: true, error: null, revision: null };
  }
  if (Number.isInteger(rev) && rev >= 0) {
    return { parseOk: true, error: null, revision: rev };
  }
  return { parseOk: false, error: "STATE_INVALID_REVISION", revision: null };
}

function inspectCanonicalModulesSchema(result) {
  if (!isPlainObject(result)) {
    return {
      canonicalModulesPresent: false,
      canonicalModulesType: "missing",
      canonicalModulesArrayLength: null,
      canonicalModulesPlainObject: false,
      knownResultKeysPresent: [],
      unknownResultKeyCount: 0,
    };
  }
  const keys = Object.keys(result);
  const knownResultKeysPresent = KNOWN_GET_RESULT_KEYS.filter((k) =>
    Object.prototype.hasOwnProperty.call(result, k)
  );
  let unknownResultKeyCount = 0;
  for (const k of keys) {
    if (!KNOWN_GET_RESULT_KEY_SET.has(k)) unknownResultKeyCount += 1;
  }
  const hasKey = Object.prototype.hasOwnProperty.call(result, "canonical_modules");
  if (!hasKey) {
    return {
      canonicalModulesPresent: false,
      canonicalModulesType: "missing",
      canonicalModulesArrayLength: null,
      canonicalModulesPlainObject: false,
      knownResultKeysPresent,
      unknownResultKeyCount,
    };
  }
  const val = result.canonical_modules;
  let canonicalModulesType = "object";
  let canonicalModulesArrayLength = null;
  if (val === undefined) {
    canonicalModulesType = "missing";
  } else if (val === null) {
    canonicalModulesType = "null";
  } else if (Array.isArray(val)) {
    canonicalModulesType = "array";
    canonicalModulesArrayLength = val.length;
  } else {
    const t = typeof val;
    if (t === "string" || t === "number" || t === "boolean" || t === "object") {
      canonicalModulesType = t;
    } else {
      canonicalModulesType = "missing";
    }
  }
  return {
    canonicalModulesPresent: true,
    canonicalModulesType,
    canonicalModulesArrayLength,
    canonicalModulesPlainObject: isPlainObject(val),
    knownResultKeysPresent,
    unknownResultKeyCount,
  };
}

export function collectRemoteModuleNamesFromMap(canonicalModules, token, expectedAppId) {
  const groups = { tasks: [], endpoints: [], handlers: [], lib: [], root: [], other: [] };
  let skippedInvalidNames = 0;
  let unexpectedInTasks = 0;
  let skippedInTasksScope = 0;
  let skippedUnrelated = 0;
  let tasksDirUncertain = false;
  let secretLeak = false;
  let malformedOsc = false;
  const unknownWrappers = new Set();
  const unknownReasons = new Set();

  if (!isPlainObject(canonicalModules)) {
    return {
      remoteDirPresent: false,
      totalFiles: 0,
      skippedInvalidNames: 0,
      skippedSymlinks: null,
      secretLeak: false,
      malformedOsc: false,
      groups,
      wrapperPresence: Object.fromEntries(TARGET_WRAPPERS.map((w) => [w, "UNKNOWN"])),
      wrapperDiagnostics: {
        tasksDirUncertain: true,
        walkErrors: 0,
        unexpectedInTasks: 0,
        skippedInTasksScope: 0,
        skippedUnrelated: 0,
        unknownReasons: ["CANONICAL_MODULES_INVALID"],
      },
    };
  }

  const markSuspicious = (rawKey, reasonForTarget, reasonForDir) => {
    const hits = matchWrapperCandidates(rawKey);
    const norm = String(rawKey || "").replace(/\\/g, "/");
    const isTraversalOrUnsafe =
      rawKey.includes("..") ||
      rawKey.includes("\\") ||
      rawKey.includes("//") ||
      rawKey.startsWith("/") ||
      CONTROL_CHAR_RE.test(rawKey) ||
      norm.split("/").some((seg) => FORBIDDEN_KEYS.has(seg));
    const inTasks = norm === "tasks" || norm.startsWith("tasks/");
    if (hits.length > 0) {
      for (const w of hits) unknownWrappers.add(w);
      unknownReasons.add(reasonForTarget);
      skippedInTasksScope += 1;
      return;
    }
    if (inTasks || isTraversalOrUnsafe) {
      tasksDirUncertain = true;
      unknownReasons.add(reasonForDir || "INVALID_NAME_IN_TASKS_SCOPE");
      skippedInTasksScope += 1;
      return;
    }
    skippedUnrelated += 1;
  };

  const validEntries = new Map();
  const seenCanonical = new Map();
  const seenWrapperLower = new Map();
  const rawKeys = Object.keys(canonicalModules).sort();

  for (const rawKey of rawKeys) {
    const val = canonicalModules[rawKey];
    const strippedKey = stripAnsi(rawKey);
    if (detectSecretLeak(rawKey, token, expectedAppId) || detectSecretLeak(strippedKey, token, expectedAppId)) {
      secretLeak = true;
    }
    if (MALFORMED_OSC_RE.test(strippedKey)) {
      malformedOsc = true;
    }

    // Exact-credential scan on source value without generic SECRET_LEAK_RE keywords.
    if (typeof val === "string" && detectExactCredentialLeak(val, token, expectedAppId)) {
      secretLeak = true;
    }

    if (typeof rawKey !== "string" || !rawKey) {
      skippedInvalidNames += 1;
      tasksDirUncertain = true;
      unknownReasons.add("EMPTY_MODULE_NAME");
      skippedInTasksScope += 1;
      continue;
    }

    const hasUnsafeSyntax =
      rawKey.startsWith("/") ||
      rawKey.includes("\\") ||
      rawKey.includes("..") ||
      rawKey.includes("//") ||
      CONTROL_CHAR_RE.test(rawKey) ||
      rawKey === "tasks";

    const rawSegments = rawKey.split("/");
    const hasInvalidSegment = rawSegments.some(
      (seg) => !seg || seg === "." || seg === ".." || FORBIDDEN_KEYS.has(seg)
    );

    const canonical = rawKey.endsWith(".js") ? rawKey : `${rawKey}.js`;
    const validName =
      !hasUnsafeSyntax &&
      !hasInvalidSegment &&
      !FORBIDDEN_KEYS.has(rawKey) &&
      SAFE_REL_PATH_RE.test(rawKey) &&
      SAFE_REL_PATH_RE.test(canonical) &&
      !detectSecretLeak(rawKey, token, expectedAppId) &&
      !detectSecretLeak(canonical, token, expectedAppId);

    if (!validName) {
      skippedInvalidNames += 1;
      markSuspicious(rawKey, "TARGET_PATH_INVALID_NAME", "INVALID_NAME_IN_TASKS_SCOPE");
      continue;
    }

    if (val === null || val === undefined) {
      // A missing source value is not proof of an invalid ordinary module.
      // Sensitive task/wrapper paths remain UNKNOWN and therefore fail closed.
      const normalized = rawKey;
      if (normalized === "tasks" || normalized.startsWith("tasks/") || matchWrapperCandidates(rawKey).length > 0) {
        markSuspicious(rawKey, "TARGET_SOURCE_NOT_REPORTED", "TASKS_SOURCE_NOT_REPORTED");
      } else {
        skippedUnrelated += 1;
      }
      continue;
    }

    if (typeof val !== "string") {
      skippedInvalidNames += 1;
      unexpectedInTasks += rawKey.startsWith("tasks/") ? 1 : 0;
      markSuspicious(canonical, "TARGET_VALUE_INVALID", "TASKS_VALUE_INVALID");
      continue;
    }

    // Detect canonicalization collisions (e.g. "tasks/foo" vs "tasks/foo.js").
    if (seenCanonical.has(canonical)) {
      skippedInvalidNames += 1;
      validEntries.delete(canonical);
      markSuspicious(canonical, "CANONICAL_PATH_COLLISION", "CANONICAL_PATH_COLLISION");
      continue;
    }
    seenCanonical.set(canonical, rawKey);

    // Detect case-insensitive wrapper collisions.
    const lower = canonical.toLowerCase();
    if (TARGET_WRAPPERS.some((w) => w.toLowerCase() === lower)) {
      if (seenWrapperLower.has(lower) && seenWrapperLower.get(lower) !== canonical) {
        const prev = seenWrapperLower.get(lower);
        validEntries.delete(prev);
        skippedInvalidNames += 1;
        markSuspicious(canonical, "CANONICAL_PATH_COLLISION", "CANONICAL_PATH_COLLISION");
        continue;
      }
      seenWrapperLower.set(lower, canonical);
    }

    validEntries.set(canonical, true);
  }

  const sortedValid = [...validEntries.keys()].sort();
  for (const clean of sortedValid) {
    const slash = clean.indexOf("/");
    if (slash === -1) {
      groups.root.push(clean);
    } else {
      const top = clean.slice(0, slash);
      if (ALLOWED_TOP_DIRS.has(top)) groups[top].push(clean);
      else groups.other.push(clean);
    }
  }

  const wrapperPresence = Object.fromEntries(
    TARGET_WRAPPERS.map((w) => {
      if (unknownWrappers.has(w)) return [w, "UNKNOWN"];
      if (validEntries.has(w)) return [w, "PRESENT"];
      if (tasksDirUncertain) return [w, "UNKNOWN"];
      return [w, "ABSENT"];
    })
  );

  return {
    remoteDirPresent: true,
    totalFiles: validEntries.size,
    skippedInvalidNames,
    skippedSymlinks: null,
    secretLeak,
    malformedOsc,
    groups,
    wrapperPresence,
    wrapperDiagnostics: {
      tasksDirUncertain,
      walkErrors: 0,
      unexpectedInTasks,
      skippedInTasksScope,
      skippedUnrelated,
      unknownReasons: [...unknownReasons].sort(),
    },
  };
}

function scanScheduleEntryFields(entry, token, expectedAppId) {
  let secretLeak = false;
  let malformedOsc = false;
  let invalidStructure = false;
  if (!isPlainObject(entry)) return { secretLeak, malformedOsc, invalidStructure };

  const scanString = (value) => {
    const stripped = stripAnsi(value);
    if (detectSecretLeak(value, token, expectedAppId) || detectSecretLeak(stripped, token, expectedAppId)) {
      secretLeak = true;
    }
    if (MALFORMED_OSC_RE.test(stripped)) malformedOsc = true;
  };

  for (const fk of ["task", "cron"]) {
    if (typeof entry[fk] === "string") scanString(entry[fk]);
  }

  // The vendor schema documents schedule entry.input. Inspect nested keys and
  // values without serializing the object (which could throw on cycles).
  const seen = new WeakSet();
  let visited = 0;
  const MAX_INPUT_DEPTH = 32;
  const MAX_INPUT_NODES = 10000;
  const visit = (value, depth) => {
    visited += 1;
    if (visited > MAX_INPUT_NODES || depth > MAX_INPUT_DEPTH) {
      invalidStructure = true;
      return;
    }
    if (typeof value === "string") {
      scanString(value);
      return;
    }
    if (value === null || typeof value === "boolean" || typeof value === "number") return;
    if (Array.isArray(value) || isPlainObject(value)) {
      if (seen.has(value)) {
        invalidStructure = true;
        return;
      }
      seen.add(value);
      if (Array.isArray(value)) {
        for (const item of value) visit(item, depth + 1);
      } else {
        for (const [key, child] of Object.entries(value)) {
          scanString(key);
          visit(child, depth + 1);
        }
      }
      return;
    }
    invalidStructure = true;
  };
  if (Object.prototype.hasOwnProperty.call(entry, "input")) visit(entry.input, 0);

  return { secretLeak, malformedOsc, invalidStructure };
}

function parseScheduleMap(schedulesObj, token, expectedAppId) {
  if (schedulesObj === undefined || schedulesObj === null) {
    // The vendor client treats omitted and explicit null schedules as
    // "not reported", not as an empty schedule map or malformed schema.
    return { present: false, parseOk: true, error: null, names: [], skippedInvalid: 0, secretLeak: false, malformedOsc: false };
  }
  if (!isPlainObject(schedulesObj)) {
    return { present: true, parseOk: false, error: "SCHEDULES_INVALID_SHAPE", names: [], skippedInvalid: 0, secretLeak: false, malformedOsc: false };
  }

  const names = [];
  let skippedInvalid = 0;
  let secretLeak = false;
  let malformedOsc = false;

  for (const k of Object.keys(schedulesObj).sort()) {
    const strippedK = stripAnsi(k);
    if (detectSecretLeak(k, token, expectedAppId) || detectSecretLeak(strippedK, token, expectedAppId)) secretLeak = true;
    if (MALFORMED_OSC_RE.test(strippedK)) malformedOsc = true;

    const entry = schedulesObj[k];
    const fieldsOk =
      isPlainObject(entry) &&
      (entry.task === undefined || typeof entry.task === "string") &&
      (entry.cron === undefined || typeof entry.cron === "string") &&
      (entry.enabled === undefined || typeof entry.enabled === "boolean") &&
      (entry.running === undefined || typeof entry.running === "boolean") &&
      (entry.paused === undefined || typeof entry.paused === "boolean") &&
      (entry.next_run === undefined || entry.next_run === null ||
        (typeof entry.next_run === "number" && Number.isFinite(entry.next_run)));

    const fieldScan = scanScheduleEntryFields(entry, token, expectedAppId);
    if (fieldScan.secretLeak) secretLeak = true;
    if (fieldScan.malformedOsc) malformedOsc = true;

    if (
      fieldsOk &&
      !fieldScan.invalidStructure &&
      !FORBIDDEN_KEYS.has(k) &&
      SAFE_SCHED_NAME_RE.test(k) &&
      !detectSecretLeak(k, token, expectedAppId)
    ) {
      names.push(k);
    } else {
      skippedInvalid += 1;
    }
  }

  return {
    present: true,
    parseOk: skippedInvalid === 0,
    error: skippedInvalid > 0 ? "SCHEDULES_INVALID_ENTRY" : null,
    names,
    skippedInvalid,
    secretLeak,
    malformedOsc,
  };
}

export function parseSchedulesFromObject(schedulesObj, token, expectedAppId) {
  return parseScheduleMap(schedulesObj, token, expectedAppId);
}

export function parseTasksResultObject(result, token, expectedAppId) {
  if (!isPlainObject(result)) {
    return {
      queueOk: false,
      pending: null,
      running: null,
      queueError: "TASKS_INVALID_SHAPE",
      schedPresent: false,
      schedParseOk: false,
      schedError: "TASKS_INVALID_SHAPE",
      scheduleNames: [],
      skippedInvalid: 0,
      secretLeak: false,
      malformedOsc: false,
    };
  }

  const queueOk =
    isPlainObject(result.queue) &&
    Number.isInteger(result.queue.pending) && result.queue.pending >= 0 &&
    Number.isInteger(result.queue.running) && result.queue.running >= 0;
  const pending = queueOk ? result.queue.pending : null;
  const running = queueOk ? result.queue.running : null;
  const scheduleInfo = parseScheduleMap(result.schedules, token, expectedAppId);

  return {
    queueOk,
    pending,
    running,
    queueError: queueOk ? null : "TASKS_INVALID_QUEUE",
    schedPresent: scheduleInfo.present,
    schedParseOk: scheduleInfo.parseOk,
    schedError: scheduleInfo.error === "SCHEDULES_INVALID_SHAPE"
      ? "TASKS_INVALID_SCHEDULES"
      : scheduleInfo.error,
    scheduleNames: scheduleInfo.names,
    skippedInvalid: scheduleInfo.skippedInvalid,
    secretLeak: scheduleInfo.secretLeak,
    malformedOsc: scheduleInfo.malformedOsc,
  };
}

async function main() {
  let secretLeakDetected = false;
  let malformedOscDetected = false;
  try {
    const expectedAppId = process.env.TGCLOUD_EXPECTED_APP_ID || "";
    const token = process.env.TGCLOUD_TOKEN || "";

    // Fail-closed identity validation (never print either value).
    if (!/^app[0-9]+$/.test(expectedAppId)) {
      console.error("[STOP] TGCLOUD_EXPECTED_APP_ID is missing or invalid format.");
      process.exitCode = 1;
      return;
    }
    if (!/^app[0-9]+:[A-Za-z0-9_-]+$/.test(token)) {
      console.error("[STOP] TGCLOUD_TOKEN is missing or invalid format.");
      process.exitCode = 1;
      return;
    }
    const tokenPrefix = token.slice(0, token.indexOf(":"));
    if (
      tokenPrefix.length !== expectedAppId.length ||
      !crypto.timingSafeEqual(Buffer.from(tokenPrefix, "utf8"), Buffer.from(expectedAppId, "utf8"))
    ) {
      console.error("[STOP] Token App ID prefix does not match expected App ID.");
      process.exitCode = 1;
      return;
    }
    console.log("[ok] Fail-closed format and App ID prefix check passed (values redacted).");

    // 1. In-memory read-only GET /<appId>/manage/get
    const getRes = await httpGetJsonStrict(expectedAppId, "get", token);
    if (getRes.secretLeak) secretLeakDetected = true;
    if (getRes.malformedOsc) malformedOscDetected = true;
    const getOk = getRes.ok;

    // 2. In-memory read-only GET /<appId>/manage/tasks
    const tasksRes = await httpGetJsonStrict(expectedAppId, "tasks", token);
    if (tasksRes.secretLeak) secretLeakDetected = true;
    if (tasksRes.malformedOsc) malformedOscDetected = true;
    const tasksOk = tasksRes.ok;

    const revInfo = getOk
      ? parseRevisionFromObject(getRes.result)
      : { parseOk: false, error: getRes.errCat || "GET_FAILED", revision: null };

    const canonicalSchema = getOk
      ? inspectCanonicalModulesSchema(getRes.result)
      : inspectCanonicalModulesSchema(null);

    const modInv = getOk
      ? collectRemoteModuleNamesFromMap(getRes.result.canonical_modules, token, expectedAppId)
      : {
          remoteDirPresent: false,
          totalFiles: 0,
          skippedInvalidNames: 0,
          skippedSymlinks: null,
          secretLeak: false,
          malformedOsc: false,
          groups: { tasks: [], endpoints: [], handlers: [], lib: [], root: [], other: [] },
          wrapperPresence: Object.fromEntries(TARGET_WRAPPERS.map((w) => [w, "UNKNOWN"])),
          wrapperDiagnostics: {
            tasksDirUncertain: true,
            walkErrors: 0,
            unexpectedInTasks: 0,
            skippedInTasksScope: 0,
            skippedUnrelated: 0,
            unknownReasons: [getRes.errCat || "GET_FAILED"],
          },
        };
    if (modInv.secretLeak) secretLeakDetected = true;
    if (modInv.malformedOsc) malformedOscDetected = true;

    const schedGet = getOk
      ? parseSchedulesFromObject(getRes.result.schedules, token, expectedAppId)
      : { present: false, parseOk: false, error: getRes.errCat || "GET_FAILED", names: [], skippedInvalid: 0, secretLeak: false, malformedOsc: false };
    if (schedGet.secretLeak) secretLeakDetected = true;
    if (schedGet.malformedOsc) malformedOscDetected = true;

    const tasksParsed = tasksOk && !malformedOscDetected
      ? parseTasksResultObject(tasksRes.result, token, expectedAppId)
      : {
          queueOk: false,
          pending: null,
          running: null,
          queueError: tasksOk ? "MALFORMED_OSC" : (tasksRes.errCat || "TASKS_FAILED"),
          schedPresent: false,
          schedParseOk: false,
          schedError: tasksOk ? "MALFORMED_OSC" : (tasksRes.errCat || "TASKS_FAILED"),
          scheduleNames: [],
          skippedInvalid: 0,
          secretLeak: false,
          malformedOsc: false,
        };
    if (tasksParsed.secretLeak) secretLeakDetected = true;
    if (tasksParsed.malformedOsc) malformedOscDetected = true;

    let schedulesSummary;
    if (malformedOscDetected) {
      schedulesSummary = {
        source: "none",
        status: "UNKNOWN",
        parseOk: false,
        error: "MALFORMED_OSC",
        names: [],
        skippedInvalid: 0,
      };
    } else if (getOk && schedGet.present && schedGet.parseOk) {
      schedulesSummary = {
        source: "manage_get.schedules",
        status: "OK",
        parseOk: true,
        error: null,
        names: schedGet.names,
        skippedInvalid: schedGet.skippedInvalid,
      };
    } else if (getOk && schedGet.present && !schedGet.parseOk) {
      schedulesSummary = {
        source: "manage_get.schedules",
        status: "UNKNOWN",
        parseOk: false,
        error: schedGet.error || "SCHEDULES_INVALID",
        names: schedGet.names,
        skippedInvalid: schedGet.skippedInvalid,
      };
    } else if (getOk && !schedGet.present && tasksOk && tasksParsed.schedPresent) {
      if (!tasksParsed.schedParseOk) {
        schedulesSummary = {
          source: "manage_tasks.schedules",
          status: "UNKNOWN",
          parseOk: false,
          error: tasksParsed.schedError || "SCHEDULES_INVALID_ENTRY",
          names: tasksParsed.scheduleNames,
          skippedInvalid: tasksParsed.skippedInvalid,
        };
      } else {
        schedulesSummary = {
          source: "manage_tasks.schedules",
          status: "OK",
          parseOk: true,
          error: null,
          names: tasksParsed.scheduleNames,
          skippedInvalid: 0,
        };
      }
    } else if (getOk && !schedGet.present && tasksOk && !tasksParsed.schedPresent) {
      schedulesSummary = {
        source: "none",
        status: "NOT_REPORTED",
        parseOk: true,
        error: null,
        names: [],
        skippedInvalid: 0,
      };
    } else if (getOk && !schedGet.present && !tasksOk && tasksRes.errCat === "UNSUPPORTED_TASKS_API") {
      schedulesSummary = {
        source: "none",
        status: "UNSUPPORTED_TASKS_API",
        parseOk: true,
        error: null,
        names: [],
        skippedInvalid: 0,
      };
    } else {
      schedulesSummary = {
        source: "none",
        status: "UNKNOWN",
        parseOk: false,
        error: !getOk ? (getRes.errCat || "GET_FAILED") : (tasksRes.errCat || "SCHEDULES_UNAVAILABLE"),
        names: [],
        skippedInvalid: schedGet.skippedInvalid + tasksParsed.skippedInvalid,
      };
    }

    const summary = {
      mode: "STRICT_READ_ONLY_INVENTORY",
      fetchStatus: getOk ? "OK" : (getRes.errCat || "UNKNOWN_API_ERROR"),
      tasksStatus: tasksOk ? "OK" : (tasksRes.errCat || "UNKNOWN_API_ERROR"),
      secretLeakDetected,
      malformedOscDetected,
      revision: revInfo.parseOk ? revInfo.revision : null,
      revisionParseOk: revInfo.parseOk,
      revisionError: revInfo.parseOk ? null : (revInfo.error || "STATE_INVALID"),
      remoteDirPresent: modInv.remoteDirPresent,
      canonicalModulesPresent: canonicalSchema.canonicalModulesPresent,
      canonicalModulesType: canonicalSchema.canonicalModulesType,
      canonicalModulesArrayLength: canonicalSchema.canonicalModulesArrayLength,
      canonicalModulesPlainObject: canonicalSchema.canonicalModulesPlainObject,
      knownResultKeysPresent: canonicalSchema.knownResultKeysPresent,
      unknownResultKeyCount: canonicalSchema.unknownResultKeyCount,
      totalFiles: modInv.totalFiles,
      skippedInvalidNames: modInv.skippedInvalidNames,
      skippedSymlinks: modInv.skippedSymlinks,
          symlinkCountStatus: modInv.skippedSymlinks === null ? "NOT_EXPOSED_BY_SOURCE" : "REPORTED",
      groups: modInv.groups,
      wrapperPresence: modInv.wrapperPresence,
      wrapperDiagnostics: modInv.wrapperDiagnostics,
      queue: {
        pending: tasksParsed.pending,
        running: tasksParsed.running,
      },
      schedules: schedulesSummary,
    };

    console.log(JSON.stringify(summary, null, 2));

    const hasUnknownWrapper = Object.values(modInv.wrapperPresence).some((v) => v === "UNKNOWN");
    const failClosed =
      secretLeakDetected ||
      malformedOscDetected ||
      !getOk ||
      !modInv.remoteDirPresent ||
      shouldFailClosedOnModuleInventory(modInv) ||
      !revInfo.parseOk ||
      hasUnknownWrapper ||
      modInv.wrapperDiagnostics.tasksDirUncertain ||
      modInv.wrapperDiagnostics.walkErrors > 0 ||
      (!tasksOk && tasksRes.errCat !== "UNSUPPORTED_TASKS_API") ||
      (tasksOk && !tasksParsed.queueOk) ||
      !schedulesSummary.parseOk ||
      schedulesSummary.skippedInvalid > 0;

    if (failClosed) {
      console.error("[RESULT] REMOTE INVENTORY FAILED OR INCOMPLETE (fail-closed; raw output suppressed for public-repo safety).");
      process.exitCode = 1;
      return;
    }
    console.log("[RESULT] REMOTE INVENTORY COMPLETE (READ-ONLY)");
  } catch {
    console.error("[STOP] Unexpected internal inventory error (details suppressed for public-repo safety).");
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
