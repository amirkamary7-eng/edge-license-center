import { useEffect, useState } from 'react';
import type { Locale } from '../i18n';
import {
  isTelegramServerlessAvailable,
  issueProvisioningChallenge,
  ServerlessProvisioningError,
  submitSecretProvisioning,
  type IssueChallengeResponse,
  type NonSensitiveConfigStatus,
  type ProvisionSecretsResponse,
} from '../serverlessProvisioning';

interface HmacSlotInput {
  id: string;
  slot: string;
  secretValue: string;
}

interface ServerlessProvisioningCardProps {
  locale: Locale;
}

function createEmptySlot(slot = '0'): HmacSlotInput {
  return {
    id: `slot-${slot}-${Math.random().toString(16).slice(2, 8)}`,
    slot,
    secretValue: '',
  };
}

export function ServerlessProvisioningCard({ locale }: ServerlessProvisioningCardProps) {
  const serverlessAvailable = isTelegramServerlessAvailable();

  const [issuingChallenge, setIssuingChallenge] = useState(false);
  const [submittingProvision, setSubmittingProvision] = useState(false);

  // Non-sensitive status & challenge metadata
  const [challengeData, setChallengeData] = useState<IssueChallengeResponse | null>(null);
  const [configStatus, setConfigStatus] = useState<NonSensitiveConfigStatus | null>(null);
  const [lastProvisionResult, setLastProvisionResult] = useState<ProvisionSecretsResponse | null>(
    null
  );

  // Safe non-secret UI feedback
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // In-memory-only secret inputs (NEVER stored in localStorage, sessionStorage, IndexedDB, URL, or logs)
  const [hmacSlots, setHmacSlots] = useState<HmacSlotInput[]>([createEmptySlot('0')]);
  const [trialRsaKeyId, setTrialRsaKeyId] = useState('');
  const [trialRsaPrivateKeyPem, setTrialRsaPrivateKeyPem] = useState('');
  const [attestationKeyId, setAttestationKeyId] = useState('');
  const [attestationPublicKeyPem, setAttestationPublicKeyPem] = useState('');

  const clearSecretInputsFromMemory = () => {
    setHmacSlots([createEmptySlot('0')]);
    setTrialRsaPrivateKeyPem('');
    setTrialRsaKeyId('');
    setAttestationKeyId('');
    setAttestationPublicKeyPem('');
  };

  // Wipe in-memory secrets immediately on component unmount
  useEffect(() => {
    return () => {
      setHmacSlots([]);
      setTrialRsaPrivateKeyPem('');
      setTrialRsaKeyId('');
      setAttestationKeyId('');
      setAttestationPublicKeyPem('');
    };
  }, []);

  const handleIssueChallenge = async () => {
    setIssuingChallenge(true);
    setStatusError(null);
    setStatusNotice(null);
    try {
      const res = await issueProvisioningChallenge();
      setChallengeData(res);
      setConfigStatus(res.currentConfigStatus);
      setStatusNotice(
        locale === 'fa'
          ? `چالش یک‌بارمصرف صادر شد (نسخه فعلی KV: v${res.currentConfigStatus.configVersion}).`
          : `One-time challenge issued (current KV configVersion: v${res.currentConfigStatus.configVersion}).`
      );
    } catch (err) {
      const safeErr =
        err instanceof ServerlessProvisioningError
          ? `${err.code}${err.reason ? ` (${err.reason})` : ''}: ${err.message}`
          : 'Challenge request failed.';
      setStatusError(safeErr);
    } finally {
      setIssuingChallenge(false);
    }
  };

  const handleAddHmacSlot = () => {
    if (hmacSlots.length >= 16) return;
    const used = new Set(hmacSlots.map((s) => s.slot));
    let nextSlot = '0';
    for (let i = 0; i < 16; i += 1) {
      if (!used.has(String(i))) {
        nextSlot = String(i);
        break;
      }
    }
    setHmacSlots((prev) => [...prev, createEmptySlot(nextSlot)]);
  };

  const handleRemoveHmacSlot = (id: string) => {
    setHmacSlots((prev) => (prev.length <= 1 ? prev : prev.filter((item) => item.id !== id)));
  };

  const handleCancelAndWipe = () => {
    clearSecretInputsFromMemory();
    setChallengeData(null);
    setStatusError(null);
    setStatusNotice(
      locale === 'fa'
        ? 'ورودی‌های محرمانه از حافظه پاک شدند.'
        : 'In-memory secret inputs have been cleared.'
    );
  };

  const handleSubmitProvision = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusError(null);
    setStatusNotice(null);

    if (!challengeData?.challenge) {
      setStatusError(
        locale === 'fa'
          ? 'ابتدا باید چالش یک‌بارمصرف صادر شود.'
          : 'Issue a one-time provisioning challenge before submitting secrets.'
      );
      return;
    }

    const handoffHmacKeys: Record<string, string> = {};
    for (const item of hmacSlots) {
      const normalizedSlot = item.slot.trim();
      const secretVal = item.secretValue.trim();
      if (!/^(?:[0-9]|1[0-5])$/.test(normalizedSlot)) {
        setStatusError('HMAC key slot must be an integer between 0 and 15.');
        return;
      }
      if (!secretVal) {
        setStatusError(`HMAC secret for slot ${normalizedSlot} is required.`);
        return;
      }
      if (Object.prototype.hasOwnProperty.call(handoffHmacKeys, normalizedSlot)) {
        setStatusError(`Duplicate HMAC key slot: ${normalizedSlot}.`);
        return;
      }
      handoffHmacKeys[normalizedSlot] = secretVal;
    }

    if (!trialRsaKeyId.trim() || !trialRsaPrivateKeyPem.trim()) {
      setStatusError('RSA Key ID and PKCS#8 RSA-2048 Private Key PEM are required.');
      return;
    }

    const cleanAttKid = attestationKeyId.trim();
    const cleanAttPubPem = attestationPublicKeyPem.trim();
    let attestationEd25519PublicKeys: Record<string, string> | undefined;
    if (cleanAttKid || cleanAttPubPem) {
      if (!cleanAttKid || !cleanAttPubPem) {
        setStatusError('Both Attestation Key ID and Ed25519 SPKI Public Key PEM must be provided together.');
        return;
      }
      if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(cleanAttPubPem)) {
        setStatusError('Private keys are forbidden in the Ed25519 Attestation Public Key field.');
        return;
      }
      attestationEd25519PublicKeys = { [cleanAttKid]: cleanAttPubPem };
    }

    const payloadChallenge = challengeData.challenge;
    const expectedVersion = configStatus?.configVersion;
    const payloadRsaKeyId = trialRsaKeyId.trim();
    const payloadRsaPem = trialRsaPrivateKeyPem.trim();

    setSubmittingProvision(true);
    try {
      const res = await submitSecretProvisioning({
        challenge: payloadChallenge,
        expectedConfigVersion: expectedVersion,
        config: {
          handoffHmacKeys,
          trialRsaPrivateKeyPem: payloadRsaPem,
          trialRsaKeyId: payloadRsaKeyId,
          ...(attestationEd25519PublicKeys ? { attestationEd25519PublicKeys } : {}),
        },
      });
      setLastProvisionResult(res);
      setConfigStatus({
        provisioned: true,
        configVersion: res.configVersion,
        activeHmacKids: res.activeHmacKids,
        trialRsaKeyId: res.trialRsaKeyId,
        activeAttestationKids: res.activeAttestationKids,
        updatedAt: res.updatedAt,
        updatedByTelegramId: res.ownerTelegramId,
      });
      setChallengeData(null);
      setStatusNotice(
        locale === 'fa'
          ? `تنظیمات رمزنگاری با موفقیت در KV ثبت شد (نسخه v${res.configVersion}).`
          : `Cryptographic configuration written to KV (configVersion v${res.configVersion}).`
      );
    } catch (err) {
      const safeErr =
        err instanceof ServerlessProvisioningError
          ? `${err.code}${err.reason ? ` (${err.reason})` : ''}: ${err.message}`
          : 'Provisioning request failed.';
      setStatusError(safeErr);
      setChallengeData(null);
    } finally {
      // Immediately clear all in-memory secret material regardless of success or failure
      clearSecretInputsFromMemory();
      setSubmittingProvision(false);
    }
  };

  return (
    <section className="bg-[#0E1525] border border-[#1F2C47] rounded-xl p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-[#F3F4F6]">
            {locale === 'fa'
              ? 'پیکربندی رمزنگاری Telegram Serverless (فقط مالک)'
              : 'Telegram Serverless Cryptographic Provisioning (Owner Only)'}
          </h2>
          <p className="text-xs text-[#9CA3AF] leading-relaxed">
            {locale === 'fa'
              ? 'ارسال فقط-نوشتنی کلیدهای 256-بیتی HMAC و کلید خصوصی RSA-2048 از طریق Telegram.WebApp.Serverless.call بدون ذخیره در مرورگر.'
              : 'Write-only owner provisioning via Telegram.WebApp.Serverless.call. Secret inputs stay strictly in memory and are cleared immediately after submit or cancel.'}
          </p>
        </div>
        <div className="text-xs font-mono text-[#9CA3AF]" dir="ltr">
          {serverlessAvailable ? 'Serverless Bridge: Available' : 'Serverless Bridge: Unavailable'}
        </div>
      </div>

      {statusError && (
        <div className="p-3 rounded-lg bg-[#2A1215] border border-[#7F1D1D] text-xs text-[#FCA5A5] font-mono" dir="ltr">
          {statusError}
        </div>
      )}

      {statusNotice && (
        <div className="p-3 rounded-lg bg-[#092420] border border-[#14B8A6]/40 text-xs text-[#99F6E4]">
          {statusNotice}
        </div>
      )}

      {/* Step 1: Separate Challenge Issuance & Non-Sensitive Status Inspection */}
      <div className="p-4 rounded-lg bg-[#0A0F1D] border border-[#1F2C47] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-semibold text-[#D4AF37]">
            {locale === 'fa'
              ? 'گام ۱: صدور چالش یک‌بارمصرف و بررسی وضعیت KV'
              : 'Step 1: Issue One-Time Challenge & Inspect Non-Sensitive KV Status'}
          </div>
          <button
            type="button"
            disabled={!serverlessAvailable || issuingChallenge || submittingProvision}
            onClick={handleIssueChallenge}
            className="px-3.5 py-1.5 rounded-lg bg-[#131C31] hover:bg-[#1B2845] disabled:opacity-50 border border-[#D4AF37]/60 text-xs font-semibold text-[#D4AF37] whitespace-nowrap"
          >
            {issuingChallenge
              ? locale === 'fa'
                ? 'در حال صدور...'
                : 'Issuing...'
              : locale === 'fa'
                ? 'صدور چالش و استعلام وضعیت'
                : 'Issue Challenge & Check Status'}
          </button>
        </div>

        {configStatus && (
          <div
            className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-[#1F2C47] text-xs font-mono"
            dir="ltr"
          >
            <div>
              <span className="text-[#9CA3AF]">Provisioned: </span>
              <span className={configStatus.provisioned ? 'text-[#2DD4BF]' : 'text-[#D4AF37]'}>
                {configStatus.provisioned ? 'yes' : 'no'}
              </span>
            </div>
            <div>
              <span className="text-[#9CA3AF]">Config Version: </span>
              <span className="text-[#F3F4F6]">v{configStatus.configVersion}</span>
            </div>
            <div>
              <span className="text-[#9CA3AF]">Active HMAC KIDs: </span>
              <span className="text-[#2DD4BF]">
                {configStatus.activeHmacKids.length > 0
                  ? configStatus.activeHmacKids.join(', ')
                  : 'none'}
              </span>
            </div>
            <div>
              <span className="text-[#9CA3AF]">RSA Key ID: </span>
              <span className="text-[#F3F4F6]">{configStatus.trialRsaKeyId ?? 'unset'}</span>
            </div>
            <div>
              <span className="text-[#9CA3AF]">Attestation KIDs: </span>
              <span className="text-[#2DD4BF]">
                {configStatus.activeAttestationKids && configStatus.activeAttestationKids.length > 0
                  ? configStatus.activeAttestationKids.join(', ')
                  : 'unset'}
              </span>
            </div>
            <div>
              <span className="text-[#9CA3AF]">Updated At: </span>
              <span className="text-[#CBD5E1]">{configStatus.updatedAt ?? '-'}</span>
            </div>
            <div>
              <span className="text-[#9CA3AF]">Updated By: </span>
              <span className="text-[#CBD5E1]">{configStatus.updatedByTelegramId ?? '-'}</span>
            </div>
          </div>
        )}

        {challengeData && (
          <div className="pt-2 border-t border-[#1F2C47] text-xs font-mono text-[#CBD5E1]" dir="ltr">
            Active Challenge Issued · Expires: {challengeData.expiresAt} (TTL:{' '}
            {challengeData.ttlSeconds}s)
          </div>
        )}
      </div>

      {/* Step 2: Separate Provisioning Submission Form (In-Memory Only, Zero Key Generation) */}
      <form
        onSubmit={handleSubmitProvision}
        autoComplete="off"
        className="p-4 rounded-lg bg-[#0A0F1D] border border-[#1F2C47] space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-[#D4AF37]">
            {locale === 'fa'
              ? 'گام ۲: ثبت کلیدهای رمزنگاری (تولیدشده به‌صورت آفلاین)'
              : 'Step 2: Provision Offline-Generated Cryptographic Keys (Write-Only)'}
          </div>
          <button
            type="button"
            onClick={handleAddHmacSlot}
            disabled={hmacSlots.length >= 16 || submittingProvision}
            className="px-2.5 py-1 rounded bg-[#131C31] border border-[#2B3B5E] text-xs text-[#CBD5E1] hover:border-[#D4AF37]"
          >
            + Add HMAC Slot
          </button>
        </div>

        <div className="space-y-2.5">
          {hmacSlots.map((slotItem) => (
            <div key={slotItem.id} className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
              <div className="w-full sm:w-28 space-y-1">
                <label className="text-xs text-[#9CA3AF]" htmlFor={`hmac-slot-${slotItem.id}`}>
                  KID (0..15)
                </label>
                <input
                  id={`hmac-slot-${slotItem.id}`}
                  type="text"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  value={slotItem.slot}
                  onChange={(e) =>
                    setHmacSlots((prev) =>
                      prev.map((item) =>
                        item.id === slotItem.id ? { ...item, slot: e.target.value } : item
                      )
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#F3F4F6]"
                />
              </div>
              <div className="flex-1 space-y-1">
                <label className="text-xs text-[#9CA3AF]" htmlFor={`hmac-val-${slotItem.id}`}>
                  256-bit HMAC Key (64-char hex or 43-char Base64URL)
                </label>
                <input
                  id={`hmac-val-${slotItem.id}`}
                  type="password"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  value={slotItem.secretValue}
                  onChange={(e) =>
                    setHmacSlots((prev) =>
                      prev.map((item) =>
                        item.id === slotItem.id ? { ...item, secretValue: e.target.value } : item
                      )
                    )
                  }
                  placeholder="Paste 32-byte offline-generated HMAC key"
                  className="w-full px-3 py-2 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#F3F4F6]"
                />
              </div>
              {hmacSlots.length > 1 && (
                <button
                  type="button"
                  onClick={() => handleRemoveHmacSlot(slotItem.id)}
                  className="px-2.5 py-2 rounded-lg bg-[#2A1215] border border-[#7F1D1D] text-xs text-[#FCA5A5]"
                >
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-[#9CA3AF]" htmlFor="trialRsaKeyIdInput">
              RSA Key ID (e.g. edge-trial-rsa-v1)
            </label>
            <input
              id="trialRsaKeyIdInput"
              type="text"
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={trialRsaKeyId}
              onChange={(e) => setTrialRsaKeyId(e.target.value)}
              placeholder="edge-trial-rsa-v1"
              className="w-full px-3 py-2 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#F3F4F6]"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[#9CA3AF]" htmlFor="expectedConfigVersionDisplay">
              Expected KV Config Version (CAS Guard)
            </label>
            <input
              id="expectedConfigVersionDisplay"
              type="text"
              dir="ltr"
              readOnly
              value={
                configStatus ? `v${configStatus.configVersion}` : 'Issue challenge to inspect'
              }
              className="w-full px-3 py-2 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#9CA3AF]"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs text-[#9CA3AF]" htmlFor="trialRsaPrivateKeyPemInput">
            RSA-2048 PKCS#8 Private Key PEM (Memory-Only, Cleared Immediately)
          </label>
          <textarea
            id="trialRsaPrivateKeyPemInput"
            rows={4}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            value={trialRsaPrivateKeyPem}
            onChange={(e) => setTrialRsaPrivateKeyPem(e.target.value)}
            placeholder="-----BEGIN PRIVATE KEY-----&#10;...&#10;-----END PRIVATE KEY-----"
            className="w-full px-3 py-2 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#F3F4F6]"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-[#9CA3AF]" htmlFor="attestationKeyIdInput">
              Ed25519 Attestation Key ID (Optional if preserving KV)
            </label>
            <input
              id="attestationKeyIdInput"
              type="text"
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={attestationKeyId}
              onChange={(e) => setAttestationKeyId(e.target.value)}
              placeholder="edge-attest-ed25519-v1"
              className="w-full px-3 py-2 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#F3F4F6]"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[#9CA3AF]" htmlFor="attestationPublicKeyPemInput">
              Ed25519 SPKI Public Key PEM (Public Key Only — No Private Key)
            </label>
            <textarea
              id="attestationPublicKeyPemInput"
              rows={3}
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={attestationPublicKeyPem}
              onChange={(e) => setAttestationPublicKeyPem(e.target.value)}
              placeholder="-----BEGIN PUBLIC KEY-----&#10;...&#10;-----END PUBLIC KEY-----"
              className="w-full px-3 py-2 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#F3F4F6]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleCancelAndWipe}
            disabled={submittingProvision}
            className="px-3.5 py-2 rounded-lg bg-[#131C31] border border-[#2B3B5E] text-xs font-medium text-[#CBD5E1]"
          >
            {locale === 'fa' ? 'پاک‌سازی حافظه / لغو' : 'Cancel & Clear Memory'}
          </button>
          <button
            type="submit"
            disabled={!serverlessAvailable || !challengeData || submittingProvision}
            className="px-4 py-2 rounded-lg bg-[#D4AF37] hover:bg-[#E5C454] disabled:opacity-50 text-[#07090F] text-xs font-semibold whitespace-nowrap"
          >
            {submittingProvision
              ? locale === 'fa'
                ? 'در حال ثبت در KV...'
                : 'Provisioning...'
              : locale === 'fa'
                ? 'ثبت تنظیمات در KV'
                : 'Provision Secrets to KV'}
          </button>
        </div>
      </form>

      {lastProvisionResult && (
        <div
          className="p-3 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#CBD5E1]"
          dir="ltr"
        >
          Last Provisioned: v{lastProvisionResult.configVersion} · RSA Key ID:{' '}
          {lastProvisionResult.trialRsaKeyId} · Active HMAC KIDs:{' '}
          {lastProvisionResult.activeHmacKids.join(', ')} · Updated: {lastProvisionResult.updatedAt}
        </div>
      )}
    </section>
  );
}
