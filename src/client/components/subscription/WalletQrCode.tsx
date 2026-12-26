import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { QrCode } from 'lucide-react';
import type { AppLocale } from '../../i18n/locale';

export interface WalletQrCodeProps {
  address: string;
  locale: AppLocale;
  size?: number;
}

const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

/**
 * Generates a real, scannable QR code directly from the verified destination wallet address
 * using a CSP-safe data URL (`img-src 'self' data:`) — zero dangerouslySetInnerHTML,
 * zero hardcoded fallback addresses.
 */
export function WalletQrCode({ address, locale, size = 168 }: WalletQrCodeProps) {
  const trimmed = address.trim();
  const isValidAddress = EVM_ADDRESS_RE.test(trimmed);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setDataUrl(null);
    setFailed(false);

    if (!isValidAddress) {
      return;
    }

    void QRCode.toDataURL(trimmed, {
      width: size * 2,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#03060B',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
    };
  }, [trimmed, isValidAddress, size]);

  if (!isValidAddress) {
    return (
      <div
        data-testid="wallet-qr-unavailable"
        className="w-[184px] h-[184px] rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex flex-col items-center justify-center gap-2 p-4 text-center"
      >
        <QrCode className="w-6 h-6 text-[var(--edge-text-muted)]" aria-hidden="true" />
        <p className="text-[11px] leading-relaxed text-[var(--edge-text-muted)]">
          {locale === 'fa'
            ? 'آدرس کیف پول معتبر برای تولید QR در دسترس نیست.'
            : 'Valid wallet address unavailable for QR generation.'}
        </p>
      </div>
    );
  }

  if (failed) {
    return (
      <div
        data-testid="wallet-qr-error"
        className="w-[184px] h-[184px] rounded-2xl bg-[var(--edge-surface-2)] border border-[var(--edge-border-subtle)] flex flex-col items-center justify-center gap-2 p-4 text-center"
      >
        <QrCode className="w-6 h-6 text-[var(--edge-danger-text)]" aria-hidden="true" />
        <p className="text-[11px] leading-relaxed text-[var(--edge-text-secondary)]">
          {locale === 'fa'
            ? 'تولید تصویر QR ناموفق بود؛ آدرس را کپی کنید.'
            : 'QR rendering failed; please copy the address directly.'}
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="wallet-qr-container"
      className="edge-qr-frame p-2 rounded-2xl inline-flex items-center justify-center"
      style={{ width: size + 16, height: size + 16 }}
    >
      {dataUrl ? (
        <img
          src={dataUrl}
          alt={
            locale === 'fa'
              ? `کد QR آدرس کیف پول Polygon PoS: ${trimmed}`
              : `QR code for Polygon PoS wallet address: ${trimmed}`
          }
          width={size}
          height={size}
          referrerPolicy="no-referrer"
          data-testid="wallet-qr-image"
          className="block rounded-lg"
        />
      ) : (
        <div
          aria-hidden="true"
          className="rounded-lg bg-slate-100 edge-skeleton-pulse"
          style={{ width: size, height: size }}
        />
      )}
    </div>
  );
}
