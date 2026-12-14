import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { AdminView } from '../src/client/components/AdminView';
import { AdminSyntheticProbesCard } from '../src/client/components/AdminSyntheticProbesCard';
import {
  analyzeBackendConcurrencyIntervals,
  defaultServerlessCall,
  formatSanitizedProbeOutput,
  isSyntheticProbesBridgeAvailable,
  sanitizeClientErrorText,
  sanitizeClientOutputForDisplay,
} from '../src/client/adminSyntheticProbes';
import type { AdminRole } from '../src/shared/types';

describe('Phase 1.8.5.1.23.7 / 1.8.5.1.23.9 — AdminSyntheticProbesCard Role Gating, Safe Controls & Sanitization', () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window?: unknown }).window = originalWindow;
    }
  });

  it('renders AdminSyntheticProbesCard ONLY for super_admin and never for non-owner roles', () => {
    const nonOwnerRoles: Array<AdminRole | null> = [null, 'admin', 'finance', 'support', 'auditor'];
    for (const role of nonOwnerRoles) {
      const html = renderToStaticMarkup(
        React.createElement(AdminView, {
          locale: 'en',
          adminRole: role,
          initialTab: 'admins',
          initialLoading: false,
        })
      );
      expect(html, `role=${String(role)} must NOT render synthetic probes card`).not.toContain(
        'data-testid="admin-synthetic-probes-card"'
      );
      expect(html, `role=${String(role)} must NOT render synthetic probes heading`).not.toContain(
        'Synthetic Serverless Capability Probes'
      );
    }

    const ownerHtml = renderToStaticMarkup(
      React.createElement(AdminView, {
        locale: 'en',
        adminRole: 'super_admin',
        initialTab: 'admins',
        initialLoading: false,
      })
    );
    expect(ownerHtml).toContain('data-testid="admin-synthetic-probes-card"');
    expect(ownerHtml).toContain('Synthetic Serverless Capability Probes (Owner-Only)');
  });

  it('exposes safe read/crypto/negative UI controls and documents why egress/cron/race actions remain internal-only', () => {
    const enHtml = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, { locale: 'en' })
    );
    expect(enHtml).toContain('Read Status');
    expect(enHtml).toContain('Read Run');
    expect(enHtml).toContain('P6B RSA-2048');
    expect(enHtml).toContain('P6C Ed25519');
    expect(enHtml).toContain('P6F Ceilings');
    expect(enHtml).toContain('Backup Negative Checks');
    expect(enHtml).toContain('Cleanup Synthetic Run');
    // Explicit P6A security block status & internal-only boundary documentation
    expect(enHtml).toContain('data-testid="p6a-disabled-security-notice"');
    expect(enHtml).toContain('DISABLED_SECURITY_BLOCK');
    expect(enHtml).toContain('P6A_OUTBOUND_FETCH_DISABLED');
    expect(enHtml).toContain('Internal-only actions intentionally excluded');
    expect(enHtml).toContain('p6a_polygon_rpc');
    expect(enHtml).toContain('p6d_*');
    expect(enHtml).toContain('SYNTHETIC_ONLY_NOT_FOR_COMMERCIAL_BACKUP');

    const faHtml = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, { locale: 'fa' })
    );
    expect(faHtml).toContain('dir="rtl"');
    expect(faHtml).toContain('پروب‌های مصنوعی سرورلس (فقط مالک)');
  });

  it('sanitizes tgc_*, app<digits>:<token>, 20+ char bot tokens, PEM, 64-hex challenges, Bearer, GitHub, CLI tokens, and initData in errors', () => {
    const fallback = 'Synthetic probe call failed.';
    const sensitiveFixtures: Array<{ raw: string; forbiddenSubstr: string }> = [
      {
        raw: 'Crash with -----BEGIN PRIVATE KEY-----SYNTHETIC_PEM_FIXTURE-----END PRIVATE KEY-----',
        forbiddenSubstr: 'BEGIN PRIVATE KEY',
      },
      {
        raw: `Challenge leaked: ${'a'.repeat(64)} in error`,
        forbiddenSubstr: 'a'.repeat(64),
      },
      {
        raw: 'Authorization failed: Bearer synthetic.jwt.fixture_token_999',
        forbiddenSubstr: 'synthetic.jwt.fixture_token_999',
      },
      {
        // Exactly 20-char suffix bot token fixture
        raw: 'Bot token exposed 1234567890:ABCDEFGHIJ0123456789 in logs',
        forbiddenSubstr: '1234567890:ABCDEFGHIJ0123456789',
      },
      {
        // Telegram Serverless tgc_* token fixture
        raw: 'Serverless auth failed with tgc_synthetic_fixture_token_12345',
        forbiddenSubstr: 'tgc_synthetic_fixture_token_12345',
      },
      {
        // Telegram Serverless app<digits>:<token> fixture
        raw: 'App credential rejected app12345678:synth_app_token_98765',
        forbiddenSubstr: 'app12345678:synth_app_token_98765',
      },
      {
        raw: 'CLI auth token tgcloud_synthetic_fixture_99999 failed',
        forbiddenSubstr: 'tgcloud_synthetic_fixture_99999',
      },
      {
        raw: 'GitHub token gho_SyntheticFixtureToken123456 rejected',
        forbiddenSubstr: 'gho_SyntheticFixtureToken123456',
      },
      {
        raw: 'GitHub PAT github_pat_SyntheticFixture_123456 rejected',
        forbiddenSubstr: 'github_pat_SyntheticFixture_123456',
      },
      {
        raw: 'Bad signature initData=query_id%3DSYNTHETIC_FIXTURE_12345&hash=abcdef0123456789',
        forbiddenSubstr: 'initData=',
      },
    ];

    for (const fixture of sensitiveFixtures) {
      const sanitized = sanitizeClientErrorText(fixture.raw, fallback);
      expect(sanitized, `sanitizeClientErrorText must replace: ${fixture.forbiddenSubstr}`).toBe(
        fallback
      );

      const rendered = renderToStaticMarkup(
        React.createElement(AdminSyntheticProbesCard, {
          locale: 'en',
          initialError: fixture.raw,
        })
      );
      expect(rendered).toContain('role="alert"');
      expect(rendered).toContain(fallback);
      expect(rendered).not.toContain(fixture.forbiddenSubstr);
    }

    // Safe non-sensitive error messages are preserved (bounded to 240 chars)
    const safeRendered = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, {
        locale: 'en',
        initialError: 'FORBIDDEN_OWNER_ONLY: owner check failed.',
      })
    );
    expect(safeRendered).toContain('FORBIDDEN_OWNER_ONLY: owner check failed.');
  });

  it('sanitizes lastOutput before rendering so sensitive keys and token fixtures never appear in DOM output', () => {
    const rawOutput = {
      ok: true,
      probe: 'P6',
      runId: 'stg_ui_sanitize_01',
      challenge: 'b'.repeat(64),
      aesKeyB64: 'SYNTHETIC_AES_KEY_MATERIAL_SHOULD_NOT_APPEAR',
      edPrivatePkcs8B64: 'SYNTHETIC_PKCS8_MATERIAL_SHOULD_NOT_APPEAR',
      nested: {
        note: 'Saw tgc_fixture_secret_99 and app987654:fixture_app_secret_88 and 1234567890:ABCDEFGHIJ0123456789',
        pem: '-----BEGIN PRIVATE KEY-----SYNTHETIC_PEM_BODY-----END PRIVATE KEY-----',
        bearer: 'Bearer synthetic_bearer_fixture_7777',
        hexLeak: 'c'.repeat(64),
        query: 'initData=query_id%3DSYNTHETIC_INITDATA_9999&hash=1234567890abcdef1234',
      },
    };

    const sanitizedObj = sanitizeClientOutputForDisplay(rawOutput) as Record<string, unknown>;
    expect(sanitizedObj.challenge).toBe('[REDACTED]');
    expect(sanitizedObj.aesKeyB64).toBe('[REDACTED]');
    expect(sanitizedObj.edPrivatePkcs8B64).toBe('[REDACTED]');

    const formatted = formatSanitizedProbeOutput(rawOutput);
    const rendered = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, {
        locale: 'en',
        initialOutput: rawOutput,
      })
    );

    const forbiddenValues = [
      'b'.repeat(64),
      'c'.repeat(64),
      'SYNTHETIC_AES_KEY_MATERIAL_SHOULD_NOT_APPEAR',
      'SYNTHETIC_PKCS8_MATERIAL_SHOULD_NOT_APPEAR',
      'tgc_fixture_secret_99',
      'app987654:fixture_app_secret_88',
      '1234567890:ABCDEFGHIJ0123456789',
      'SYNTHETIC_PEM_BODY',
      'synthetic_bearer_fixture_7777',
      'SYNTHETIC_INITDATA_9999',
    ];
    for (const secret of forbiddenValues) {
      expect(formatted, `formatted output must not leak ${secret}`).not.toContain(secret);
      expect(rendered, `rendered UI output must not leak ${secret}`).not.toContain(secret);
    }

    expect(rendered).toContain('data-testid="synthetic-probes-last-output"');
    expect(rendered).toContain('stg_ui_sanitize_01');
    expect(rendered).toContain('[REDACTED]');
  });

  it('sanitizes bridge errors in defaultServerlessCall and accurately detects bridge availability', async () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    expect(isSyntheticProbesBridgeAvailable()).toBe(false);
    const noBridgeHtml = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, { locale: 'en' })
    );
    expect(noBridgeHtml).toContain('Serverless Bridge Unavailable');

    // Mock Telegram Serverless bridge returning sensitive token in error payload
    (globalThis as unknown as { window: unknown }).window = {
      Telegram: {
        WebApp: {
          Serverless: {
            call: (
              _endpoint: string,
              _payload: Record<string, unknown>,
              cb: (err: { type?: string; message?: string; parameters?: Record<string, unknown> } | null) => void
            ) => {
              cb({
                type: 'AUTH_ERROR',
                message: 'Failed with tgc_bridge_secret_fixture_123 and app424242:secret_val_999',
              });
            },
          },
        },
      },
    };
    expect(isSyntheticProbesBridgeAvailable()).toBe(true);
    const bridgeHtml = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, { locale: 'en' })
    );
    expect(bridgeHtml).toContain('Serverless Bridge Detected');

    await expect(
      defaultServerlessCall('adminSyntheticProbes', { action: 'status' })
    ).rejects.toMatchObject({
      name: 'AdminSyntheticProbesError',
      message: 'Synthetic probe request failed.',
    });
  });

  it('strictly separates clock domains and never inflates zero-ms or back-to-back serial intervals as concurrent', () => {
    // 10 serial zero-duration intervals at the same millisecond
    const zeroMs = Array.from({ length: 10 }, () => ({
      startedAtMs: 5000,
      finishedAtMs: 5000,
      isolateInstanceId: 'iso_1',
    }));
    const zeroAnalysis = analyzeBackendConcurrencyIntervals(zeroMs);
    expect(zeroAnalysis.zeroDurationIntervalCount).toBe(10);
    expect(zeroAnalysis.maxConcurrentInFlight).toBe(1);
    expect(zeroAnalysis.strictOverlapPairCount).toBe(0);
    expect(zeroAnalysis.provenConcurrent).toBe(false);

    // Back-to-back touching serial intervals [100, 110) and [110, 120)
    const serialTouching = [
      { startedAtMs: 100, finishedAtMs: 110, isolateInstanceId: 'iso_1' },
      { startedAtMs: 110, finishedAtMs: 120, isolateInstanceId: 'iso_1' },
    ];
    const serialAnalysis = analyzeBackendConcurrencyIntervals(serialTouching);
    expect(serialAnalysis.maxConcurrentInFlight).toBe(1);
    expect(serialAnalysis.strictOverlapPairCount).toBe(0);
    expect(serialAnalysis.provenConcurrent).toBe(false);

    // Real strict overlap on same-isolate performance.now monotonic clock
    const overlappingMono = [
      {
        startedAtMs: 1000,
        finishedAtMs: 1000,
        monotonicStartMs: 10.1,
        monotonicEndMs: 14.8,
        clockSource: 'performance.now',
        isolateInstanceId: 'iso_1',
      },
      {
        startedAtMs: 1000,
        finishedAtMs: 1000,
        monotonicStartMs: 12.2,
        monotonicEndMs: 16.5,
        clockSource: 'performance.now',
        isolateInstanceId: 'iso_1',
      },
    ];
    const monoAnalysis = analyzeBackendConcurrencyIntervals(overlappingMono);
    expect(monoAnalysis.clockDomain).toBe('backend_monotonic_single_isolate');
    expect(monoAnalysis.clockDomainsSeparated).toBe(true);
    expect(monoAnalysis.maxConcurrentInFlight).toBe(2);
    expect(monoAnalysis.strictOverlapPairCount).toBe(1);
    expect(monoAnalysis.provenConcurrent).toBe(true);
  });

  it('Phase 1.8.5.1.24.2 #5: preserves benign SHA-256 integrity digests while still redacting challenges, tokens, private keys, arbitrary 64-hex, and smuggling attempts', () => {
    const validSnapshotSha = '1'.repeat(64);
    const validManifestSha = '2'.repeat(64);
    const validManifestDigest = '3'.repeat(64);
    const leakedChallenge = '4'.repeat(64);
    const leakedAuthHex = '5'.repeat(64);
    const spoofedInlineHex = '6'.repeat(64);
    const mixedDigestHex = '7'.repeat(64);

    const payload = {
      ok: true,
      probe: 'BACKUP',
      runId: 'stg_ui_digest_01',
      snapshotSha256: validSnapshotSha,
      manifestSha256: validManifestSha,
      manifestDigest: validManifestDigest,
      nested: {
        summary: {
          snapshotSha256: validSnapshotSha,
          manifestSha256: validManifestSha,
          manifestDigest: validManifestDigest,
        },
        // Negative cases: MUST remain redacted
        challenge: leakedChallenge,
        token: leakedAuthHex,
        otherHex64: leakedAuthHex,
        authorization: 'Bearer synthetic_secret_bearer_token_999',
        privateKey: '-----BEGIN PRIVATE KEY-----SYNTHETIC_PEM-----END PRIVATE KEY-----',
        credentials: 'tgc_synthetic_secret_12345 app999999:synthetic_app_999',
        spoofedNote: `"snapshotSha256": "${spoofedInlineHex}"`,
        arrayHex: [leakedAuthHex],
      },
      // Negative smuggling inside allowlisted field names: non-exact 64-hex MUST be redacted!
      smuggledCases: [
        {
          snapshotSha256: `${mixedDigestHex} Bearer secret_tail_token_12345`,
          manifestSha256: 'tgc_smuggled_token_in_manifest_field',
          manifestDigest: {
            token: 'nested_secret_inside_digest_obj',
            rawHex: leakedAuthHex,
          },
        },
      ],
    };

    const sanitizedObj = sanitizeClientOutputForDisplay(payload) as Record<string, any>;
    // Positive: exact benign 64-hex digests preserved
    expect(sanitizedObj.snapshotSha256).toBe(validSnapshotSha);
    expect(sanitizedObj.manifestSha256).toBe(validManifestSha);
    expect(sanitizedObj.manifestDigest).toBe(validManifestDigest);
    expect(sanitizedObj.nested.summary.snapshotSha256).toBe(validSnapshotSha);
    expect(sanitizedObj.nested.summary.manifestSha256).toBe(validManifestSha);
    expect(sanitizedObj.nested.summary.manifestDigest).toBe(validManifestDigest);

    // Negative: sensitive fields and non-allowlisted 64-hex remain strictly redacted
    expect(sanitizedObj.nested.challenge).toBe('[REDACTED]');
    expect(sanitizedObj.nested.token).toBe('[REDACTED]');
    expect(sanitizedObj.nested.authorization).toBe('[REDACTED]');
    expect(sanitizedObj.nested.privateKey).toBe('[REDACTED]');
    expect(sanitizedObj.nested.otherHex64).toBe('[REDACTED_HEX64]');
    expect(sanitizedObj.nested.arrayHex[0]).toBe('[REDACTED_HEX64]');
    expect(sanitizedObj.nested.spoofedNote).not.toContain(spoofedInlineHex);
    expect(sanitizedObj.smuggledCases[0].snapshotSha256).not.toContain(mixedDigestHex);
    expect(sanitizedObj.smuggledCases[0].snapshotSha256).not.toContain('secret_tail_token_12345');
    expect(sanitizedObj.smuggledCases[0].manifestSha256).not.toContain('tgc_smuggled_token');
    expect(sanitizedObj.smuggledCases[0].manifestDigest.token).toBe('[REDACTED]');
    expect(sanitizedObj.smuggledCases[0].manifestDigest.rawHex).toBe('[REDACTED_HEX64]');

    const formatted = formatSanitizedProbeOutput(payload);
    const rendered = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, {
        locale: 'en',
        initialOutput: payload,
      })
    );

    // Formatted JSON & rendered HTML preserve the 3 benign digests
    for (const benignDigest of [validSnapshotSha, validManifestSha, validManifestDigest]) {
      expect(formatted).toContain(benignDigest);
      expect(rendered).toContain(benignDigest);
    }

    // Formatted JSON & rendered HTML NEVER leak any secret, challenge, token, or spoofed/smuggled hex
    for (const forbidden of [
      leakedChallenge,
      leakedAuthHex,
      spoofedInlineHex,
      mixedDigestHex,
      'synthetic_secret_bearer_token_999',
      'SYNTHETIC_PEM',
      'tgc_synthetic_secret_12345',
      'app999999:synthetic_app_999',
      'secret_tail_token_12345',
      'tgc_smuggled_token_in_manifest_field',
      'nested_secret_inside_digest_obj',
    ]) {
      expect(formatted, `formatted output must not leak ${forbidden}`).not.toContain(forbidden);
      expect(rendered, `rendered UI output must not leak ${forbidden}`).not.toContain(forbidden);
    }

    // Error text sanitization STILL blocks 64-hex digests/challenges in error banners
    expect(sanitizeClientErrorText(`Error with ${validSnapshotSha}`, 'Fallback.')).toBe('Fallback.');
  });

  it('Phase 1.8.5.1.24.4 A + L-1: safely renders disabled P6A status and avoids placeholder collisions in formatSanitizedProbeOutput', () => {
    const validSnapshotSha = 'a'.repeat(64);
    const validManifestSha = 'b'.repeat(64);
    const validManifestDigest = 'c'.repeat(64);
    const arbitraryHex = 'd'.repeat(64);

    // L-1: user-controlled literal equal to former internal placeholder MUST NOT corrupt JSON
    const collisionPayload = {
      ok: true,
      probe: 'BACKUP',
      runId: 'stg_ui_placeholder_collision_01',
      snapshotSha256: validSnapshotSha,
      manifestSha256: validManifestSha,
      manifestDigest: validManifestDigest,
      userNote: '__BENIGN_SHA256_PLACEHOLDER_0__',
      secondNote: '__BENIGN_SHA256_PLACEHOLDER_1__',
      quotedCollision: '"__BENIGN_SHA256_PLACEHOLDER_0__"',
      // Non-exact-case field MUST NOT bypass redaction and MUST stay valid JSON
      SNAPSHOTSHA256: arbitraryHex,
      arbitraryHex,
      secretField: 'Bearer synthetic_secret_placeholder_collision_999',
    };

    const formatted = formatSanitizedProbeOutput(collisionPayload);
    // Must remain strictly valid JSON after redaction
    const parsed = JSON.parse(formatted) as Record<string, unknown>;

    // Allowlisted exact SHA-256 digests preserved
    expect(parsed.snapshotSha256).toBe(validSnapshotSha);
    expect(parsed.manifestSha256).toBe(validManifestSha);
    expect(parsed.manifestDigest).toBe(validManifestDigest);

    // Literal placeholder strings preserved verbatim (never overwritten or corrupted)
    expect(parsed.userNote).toBe('__BENIGN_SHA256_PLACEHOLDER_0__');
    expect(parsed.secondNote).toBe('__BENIGN_SHA256_PLACEHOLDER_1__');
    expect(parsed.quotedCollision).toBe('"__BENIGN_SHA256_PLACEHOLDER_0__"');

    // Non-allowlisted / wrong-case 64-hex and secrets remain redacted
    expect(parsed.SNAPSHOTSHA256).toBe('[REDACTED_HEX64]');
    expect(parsed.arbitraryHex).toBe('[REDACTED_HEX64]');
    expect(parsed.secretField).toBe('[REDACTED]');
    expect(formatted).not.toContain(arbitraryHex);
    expect(formatted).not.toContain('synthetic_secret_placeholder_collision_999');

    // Phase 1.8.5.1.24.4 A: P6A disabled payload renders clearly and safely in Admin UI
    const p6aDisabledPayload = {
      probe: 'P6A',
      action: 'p6a_polygon_rpc',
      runId: 'stg_ui_p6a_disabled',
      passed: false,
      status: 'DISABLED_SECURITY_BLOCK',
      error: 'P6A_OUTBOUND_FETCH_DISABLED',
      cloudCompatible: false,
    };
    const renderedP6a = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, {
        locale: 'en',
        initialOutput: p6aDisabledPayload,
      })
    );
    expect(renderedP6a).toContain('data-testid="p6a-disabled-security-notice"');
    expect(renderedP6a).toContain('DISABLED_SECURITY_BLOCK');
    expect(renderedP6a).toContain('P6A_OUTBOUND_FETCH_DISABLED');
    expect(renderedP6a).toContain('data-testid="synthetic-probes-last-output"');
  });

  it('Phase 1.8.5.1.24.6 B: sanitizes PEM markers in nested/outer object keys, values, arrays, and quoted keys while always emitting valid JSON', () => {
    const validSnapshotSha = '1'.repeat(64);
    const validManifestSha = '2'.repeat(64);
    const validManifestDigest = '3'.repeat(64);
    const nonAllowlistedHex = '9'.repeat(64);

    // 1. BEGIN PRIVATE KEY in nested object key + END PRIVATE KEY in outer object key
    const nestedBeginOuterEnd = {
      snapshotSha256: validSnapshotSha,
      nested: {
        'k1 -----BEGIN PRIVATE KEY-----': 'secret_nested_value_1',
        manifestSha256: validManifestSha,
      },
      'k3 -----END PRIVATE KEY-----': 'secret_outer_value_3',
    };
    const out1 = formatSanitizedProbeOutput(nestedBeginOuterEnd);
    const parsed1 = JSON.parse(out1) as Record<string, any>;
    expect(parsed1.snapshotSha256).toBe(validSnapshotSha);
    expect(parsed1.nested.manifestSha256).toBe(validManifestSha);
    expect(out1).not.toContain('BEGIN PRIVATE KEY');
    expect(out1).not.toContain('END PRIVATE KEY');
    expect(out1).not.toContain('secret_nested_value_1');
    expect(out1).not.toContain('secret_outer_value_3');
    expect(parsed1.nested['k1 [REDACTED_PEM_HEADER]']).toBe('[REDACTED]');
    expect(parsed1['k3 [REDACTED_PEM_FOOTER]']).toBe('[REDACTED]');

    // 2. Reverse nesting and ordering (END in nested key + BEGIN in outer key; outer BEGIN before nested END)
    const reverseOrderCases = [
      {
        nested: { 'inner -----END RSA PRIVATE KEY-----': 'inner_secret_a' },
        'outer -----BEGIN RSA PRIVATE KEY-----': 'outer_secret_a',
        manifestDigest: validManifestDigest,
      },
      {
        'outer -----BEGIN EC PRIVATE KEY-----': 'outer_secret_b',
        nested: { 'inner -----END EC PRIVATE KEY-----': 'inner_secret_b' },
        snapshotSha256: validSnapshotSha,
      },
    ];
    for (const payload of reverseOrderCases) {
      const formatted = formatSanitizedProbeOutput(payload);
      const parsed = JSON.parse(formatted) as Record<string, unknown>;
      expect(typeof parsed).toBe('object');
      expect(formatted).not.toContain('BEGIN ');
      expect(formatted).not.toContain('END ');
      expect(formatted).not.toContain('inner_secret_');
      expect(formatted).not.toContain('outer_secret_');
    }

    // 3. PEM markers in ordinary string values, arrays, nested objects, quotes & backslashes in keys, plus allowlisted digests
    const complexPayload = {
      snapshotSha256: validSnapshotSha,
      manifestSha256: validManifestSha,
      manifestDigest: validManifestDigest,
      ordinaryPemBlock: 'prefix -----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0\n-----END PRIVATE KEY----- suffix',
      ordinaryPemHeaderOnly: 'leaked -----BEGIN RSA PRIVATE KEY-----',
      ordinaryPemFooterOnly: 'leaked -----END RSA PRIVATE KEY-----',
      mixedArray: [
        '-----BEGIN PRIVATE KEY-----',
        {
          'arrKey "quoted" \\backslash\\ -----BEGIN PRIVATE KEY-----': 'hidden_arr_val',
          'arrKey2 "quoted" \\backslash\\ -----END PRIVATE KEY-----': 'hidden_arr_val_2',
          nonAllowlistedHex,
          snapshotSha256: validSnapshotSha,
        },
        '-----END PRIVATE KEY-----',
      ],
      'keyWith"Quotes"And\\Backslash\\Bearer super_secret_kv_leak_999': 'safe_val_under_bearer_key',
      'token"with"quotes': 'must_be_redacted_by_original_key',
      '-----BEGIN PRIVATE KEY-----snapshotSha256': nonAllowlistedHex,
    };
    const outComplex = formatSanitizedProbeOutput(complexPayload);
    const parsedComplex = JSON.parse(outComplex) as Record<string, any>;

    // Allowlisted digests preserved strictly on exact original keys
    expect(parsedComplex.snapshotSha256).toBe(validSnapshotSha);
    expect(parsedComplex.manifestSha256).toBe(validManifestSha);
    expect(parsedComplex.manifestDigest).toBe(validManifestDigest);
    expect(parsedComplex.mixedArray[1].snapshotSha256).toBe(validSnapshotSha);

    // Original-key sensitivity preserved even with quotes/backslashes/PEM fragments
    expect(parsedComplex['token"with"quotes']).toBe('[REDACTED]');
    expect(parsedComplex['[REDACTED_PEM_HEADER]snapshotSha256']).toBe('[REDACTED]');

    // Zero leakage of PEM markers, PEM body, Bearer secret, or non-allowlisted 64-hex
    for (const forbidden of [
      'BEGIN PRIVATE KEY',
      'END PRIVATE KEY',
      'BEGIN RSA PRIVATE KEY',
      'END RSA PRIVATE KEY',
      'MIIEvAIBADANBgkqhkiG9w0',
      'hidden_arr_val',
      'super_secret_kv_leak_999',
      'must_be_redacted_by_original_key',
      nonAllowlistedHex,
    ]) {
      expect(outComplex, `must not leak ${forbidden}`).not.toContain(forbidden);
    }

    // Rendered UI card also stays clean and never leaks PEM markers or secrets
    const renderedComplex = renderToStaticMarkup(
      React.createElement(AdminSyntheticProbesCard, {
        locale: 'en',
        initialOutput: complexPayload,
      })
    );
    expect(renderedComplex).not.toContain('BEGIN PRIVATE KEY');
    expect(renderedComplex).not.toContain('END PRIVATE KEY');
    expect(renderedComplex).not.toContain('super_secret_kv_leak_999');
    expect(renderedComplex).not.toContain(nonAllowlistedHex);
    expect(renderedComplex).toContain(validSnapshotSha);

    // sanitizeClientErrorText blocks standalone PEM footer and secret-bearing RATE_LIMITED errors
    expect(sanitizeClientErrorText('leak -----END PRIVATE KEY-----', 'SAFE_ERR')).toBe('SAFE_ERR');
    expect(
      sanitizeClientErrorText('RATE_LIMITED Bearer super_secret_kv_leak_999 on delete', 'SAFE_ERR')
    ).toBe('SAFE_ERR');
  });
});
