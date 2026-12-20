# EDGE LICENSE CENTER — Cloud Runtime Probe Checklist

**Status:** `NOT_EXECUTED` (Phase 57.2.5 — Preparation Only)
**Execution Policy:** Do **NOT** execute against Production. Run only in an isolated Staging `tgcloud` environment with explicit Owner approval.
**Architecture Constraint:** `tgcloud` canonical authority · Cloudflare Gateway stateless · Payment mode strictly `DRY_RUN` · Wallet Ownership Gate strictly `PENDING_OWNER_VERIFICATION`.

> Local Vitest + `better-sqlite3` tests validate deterministic business logic only. They do **NOT** prove `tgcloud` Cloud Runtime behavior for the 8 items below.

---

## 1. `crypto.subtle.digest` (SHA-256)
- **Why Required:** Order Snapshot integrity verification (`verifyOrderSnapshotIntegrity`) and deterministic hashing without Node `crypto`.
- **Current SDK Status:** `UNVERIFIED_CLOUD` (not listed in `@tgcloud/cli@0.3.0` `tgcloud-sdk.md`).
- **Staging Probe Procedure:**
  1. Check `typeof globalThis.crypto?.subtle?.digest === 'function'`.
  2. Hash fixed UTF-8 vector `"abc"` with `'SHA-256'`.
  3. Compare hex digest against NIST FIPS 180-4 expected value:
     `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`.
- **Pass Criteria:** Exact byte-for-byte digest match with zero exceptions.
- **Fail Action:** Block commercial live rollout; evaluate pure-JS SHA-256 or platform-supported hashing alternative.
- **Probe Status:** `NOT_EXECUTED`

## 2. `crypto.getRandomValues`
- **Why Required:** Order lock holder IDs (`generateLockHolder`), nonces, and order codes.
- **Current SDK Status:** `UNVERIFIED_CLOUD` (not listed in `tgcloud-sdk.md`).
- **Staging Probe Procedure:**
  1. Check `typeof globalThis.crypto?.getRandomValues === 'function'`.
  2. Generate two 16-byte `Uint8Array` samples.
  3. Verify both are non-zero and not equal across consecutive calls.
- **Pass Criteria:** Returns cryptographically populated distinct buffers without throwing.
- **Fail Action:** Block live rollout; fail closed for lock/nonce generation.
- **Probe Status:** `NOT_EXECUTED`

## 3. `kv.compareAndSwap`
- **Why Required:** Atomic optimistic concurrency for `commercial_config` versioning and Wallet Ownership Gate transitions.
- **Current SDK Status:** `DOCUMENTED_OFFICIAL` (`tgcloud-sdk.md` lines 437–469) — cloud atomicity under real contention still requires Staging proof.
- **Staging Probe Procedure:**
  1. Use an isolated probe key prefix (e.g. `stg_probe_cas_<runId>`).
  2. Initialize with `kv.set(key, { v: 1 }, { ttl: 120 })`.
  3. Fire two parallel `kv.compareAndSwap(key, { v: 1 }, { v: 2A }, { ttl: 120 })` and `kv.compareAndSwap(key, { v: 1 }, { v: 2B }, { ttl: 120 })` calls.
  4. Verify via `kv.get(key, { consistent: true })`.
- **Pass Criteria:** Exactly **one** call succeeds (`true`), the other fails (`false`), and final value matches the winner consistently. Clean up key after test.
- **Fail Action:** Block config mutations in live mode until single-writer serialization is proven.
- **Probe Status:** `NOT_EXECUTED`

## 4. `INSERT ... ON CONFLICT DO NOTHING RETURNING`
- **Why Required:** Atomic single-flight locks (`entity_fences`), idempotency keys, and `UNIQUE(tx_hash)` duplicate payment prevention in `payments`.
- **Current SDK Status:** SQLite/Drizzle surface documented, exact Cloud D1/SQLite `RETURNING` semantics on conflict must be confirmed in Staging.
- **Staging Probe Procedure:**
  1. Target ONLY an isolated `stg_*` probe table (never commercial or trial tables).
  2. Insert identical unique-key row twice concurrently via `.insert(...).values(...).onConflictDoNothing().returning()`.
  3. Assert exactly one invocation returns `[row]` (length 1) and the second returns `[]` (length 0).
  4. Verify total row count is `1`.
- **Pass Criteria:** Strictly one winner row returned and zero duplicate rows stored.
- **Fail Action:** Block payment recording and switch to verified two-step transactional/CAS conflict detection.
- **Probe Status:** `NOT_EXECUTED`

## 5. `sdk/fetch`
- **Why Required:** Future outbound HTTPS JSON-RPC communication from `polygonRpcAdapter.js` (currently Mock-Only).
- **Current SDK Status:** `DOCUMENTED_OFFICIAL` (`tgcloud-sdk.md` lines 362–405).
- **Staging Probe Procedure:**
  1. Send synthetic HTTPS `POST` with `Content-Type: application/json` to a controlled Staging echo/mock endpoint (NOT live Polygon RPC, NOT production wallet).
  2. Verify `res.status`, `res.ok`, `res.url`, `res.headers.get('retry-after')`, and single-read `await res.text()`.
  3. Confirm behavior on HTTP `429`, HTTP `500`, and malformed JSON body (must resolve with `ok === false`, not crash runtime).
- **Pass Criteria:** Matches adapter assumptions for status codes, header access (case-insensitive), and body text reading.
- **Fail Action:** Update `polygonRpcAdapter.js` response normalization before any RPC connectivity phase.
- **Probe Status:** `NOT_EXECUTED`

## 6. Redirect Behavior (`redirect: 'manual'` vs Auto-Follow)
- **Why Required:** Prevent SSRF/open-redirect bypasses out of the strict HTTPS RPC host allowlist.
- **Current SDK Status:** `tgcloud-sdk.md` lines 401–402 states redirects are followed automatically (web-parity) and `res.url` is the final URL; `redirect: 'manual'` is **NOT** documented (`UNVERIFIED_CLOUD`).
- **Staging Probe Procedure:**
  1. Call `sdk/fetch` against a controlled Staging endpoint returning `302 Location: https://<secondary-staging-echo>/target`.
  2. Test both default options and `{ redirect: 'manual' }`.
  3. Record: whether `302` is returned directly or followed, exact value of `res.redirected`, and exact value of `res.url`.
  4. Verify whether `polygonRpcAdapter.js`'s `verifyFinalResponseUrlAgainstAllowlist` catches an out-of-allowlist destination in the actual Cloud runtime.
- **Pass Criteria:** Either `3xx` is surfaced directly OR `res.url` reliably exposes the true final destination so allowlist rejection always triggers.
- **Fail Action:** If runtime follows redirects AND masks/omits `res.url`, outbound RPC MUST remain blocked until platform provides strict redirect control.
- **Probe Status:** `NOT_EXECUTED`

## 7. `AbortController` / `AbortSignal` & Platform Timeout
- **Why Required:** Guarantee bounded latency for outbound RPC requests without relying on unsupported `setTimeout` / `setInterval`.
- **Current SDK Status:** `setTimeout` / `setInterval` are explicitly **`NOT_SUPPORTED`** (`tgcloud-sdk.md` line 46). `AbortController` / `AbortSignal` / `fetch` timeout options are **NOT** documented (`UNVERIFIED_CLOUD`).
- **Staging Probe Procedure:**
  1. Check `typeof globalThis.AbortController`, `typeof globalThis.AbortSignal`, and `typeof globalThis.AbortSignal?.timeout`.
  2. Check whether `sdk/fetch` honors `{ signal }` when passed an aborted `AbortSignal`.
  3. Record exact wall-clock execution limit enforced by the `tgcloud` isolate runtime before forced termination.
  4. Confirm `polygonRpcAdapter.capabilities.timeoutGuaranteed` stays `false` unless hard timeout cancellation is proven end-to-end.
- **Pass Criteria:** Verified runtime-supported abort/timeout mechanism OR explicit owner acceptance of `timeoutGuaranteed: false` with bounded single-call retry architecture.
- **Fail Action:** Keep `timeoutGuaranteed: false` and forbid blocking synchronous multi-call RPC loops inside user-facing Mini App endpoints.
- **Probe Status:** `NOT_EXECUTED`

## 8. Multi-Isolate Concurrency
- **Why Required:** Ensure `entity_fences` single-flight locks, `commercial_idempotency`, and `payments.tx_hash` uniqueness hold across independent concurrent Cloud isolates.
- **Current SDK Status:** `UNVERIFIED_CLOUD`.
- **Staging Probe Procedure:**
  1. Trigger >= 5 simultaneous invocations targeting the same isolated `stg_*` entity key from independent HTTP requests (not inside a single JS `Promise.all`).
  2. Measure winner count on `entity_fences` lock acquisition, `kv.compareAndSwap`, and duplicate `tx_hash` insert test row.
  3. Verify zero partial writes, zero double-confirmations, and clean stale-lease recovery after expiry.
- **Pass Criteria:** Strictly 1 lock winner, strictly 1 unique row inserted, zero phantom/corrupted state across all concurrent requests.
- **Fail Action:** Block `ACTIVE_LIVE` transition until strict database/KV isolation is confirmed under real multi-isolate load.
- **Probe Status:** `NOT_EXECUTED`

---

## Execution Sign-Off (Must remain blank until authorized Staging run)
- Executed By: `NOT_EXECUTED`
- Staging Environment Ref: `N/A`
- Run Timestamp (UTC): `N/A`
- Owner Sign-Off: `PENDING`
