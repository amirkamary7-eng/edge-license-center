import type {
  GatewayClientRequestBody,
  GatewayErrorCode,
  GatewayRequestAction,
  TrialHandoffRequestBody,
} from './types';

export class GatewayHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: GatewayErrorCode,
    message: string,
    public readonly details?: Record<string, string | number | boolean>,
    public readonly extraHeaders?: Record<string, string>
  ) {
    super(message);
    this.name = 'GatewayHttpError';
  }
}

const ALLOWED_ACTIONS: ReadonlySet<GatewayRequestAction> = new Set([
  'ping',
  'license_status',
  'device_heartbeat',
]);

const DEVICE_ID_REGEX = /^[a-zA-Z0-9._:-]{8,128}$/;
const CLIENT_VERSION_REGEX = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]{1,32})?$/;

export function assertJsonContentType(request: Request): void {
  const contentType = request.headers.get('Content-Type')?.trim() ?? '';
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mediaType !== 'application/json') {
    throw new GatewayHttpError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Content-Type header must be application/json.'
    );
  }
}

/**
 * Reads a request body as UTF-8 text while enforcing a strict maximum byte size
 * on both `Content-Length` (fast fail) and the actual byte stream (chunked-transfer safe).
 */
export async function readBoundedBodyText(request: Request, maxBytes: number): Promise<string> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const parsedLength = Number(contentLengthHeader);
    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      throw new GatewayHttpError(400, 'MALFORMED_REQUEST', 'Invalid Content-Length header.');
    }
    if (parsedLength > maxBytes) {
      throw new GatewayHttpError(413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds size limit.', {
        maxPayloadBytes: maxBytes,
      });
    }
  }

  if (!request.body) {
    return '';
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new GatewayHttpError(
            413,
            'PAYLOAD_TOO_LARGE',
            'Request payload exceeds size limit.',
            { maxPayloadBytes: maxBytes }
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

export function parseStrictJsonObject(rawBody: string): Record<string, unknown> {
  if (!rawBody.trim()) {
    throw new GatewayHttpError(400, 'INVALID_JSON', 'Request body must be a non-empty JSON object.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new GatewayHttpError(400, 'INVALID_JSON', 'Request body contains invalid JSON.');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GatewayHttpError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  }

  return parsed as Record<string, unknown>;
}

export function validateTimestampHeader(
  rawTimestamp: string | null,
  nowMs: number,
  maxSkewSeconds: number
): number {
  if (!rawTimestamp || !rawTimestamp.trim()) {
    throw new GatewayHttpError(
      400,
      'INVALID_TIMESTAMP',
      'X-Request-Timestamp header is required (Unix epoch seconds).'
    );
  }

  if (!/^\d{10}$/.test(rawTimestamp.trim())) {
    throw new GatewayHttpError(
      400,
      'INVALID_TIMESTAMP',
      'X-Request-Timestamp must be a 10-digit Unix timestamp in seconds.'
    );
  }

  const timestampSec = Number.parseInt(rawTimestamp.trim(), 10);
  const nowSec = Math.floor(nowMs / 1000);
  const skew = Math.abs(nowSec - timestampSec);

  if (skew > maxSkewSeconds) {
    throw new GatewayHttpError(
      400,
      'INVALID_TIMESTAMP',
      'Request timestamp is outside the allowed clock skew window.',
      { maxSkewSeconds }
    );
  }

  return timestampSec;
}

export function validateGatewayClientRequestBody(
  rawObj: Record<string, unknown>
): GatewayClientRequestBody {
  const allowedTopKeys = new Set(['action', 'deviceId', 'clientVersion', 'payload']);
  for (const key of Object.keys(rawObj)) {
    if (!allowedTopKeys.has(key)) {
      throw new GatewayHttpError(
        400,
        'MALFORMED_REQUEST',
        `Unexpected request field: ${key}.`
      );
    }
  }

  const action = rawObj.action;
  if (typeof action !== 'string' || !ALLOWED_ACTIONS.has(action as GatewayRequestAction)) {
    throw new GatewayHttpError(
      400,
      'MALFORMED_REQUEST',
      'Field "action" must be one of: ping, license_status, device_heartbeat.'
    );
  }

  const deviceId = rawObj.deviceId;
  if (typeof deviceId !== 'string' || !DEVICE_ID_REGEX.test(deviceId)) {
    throw new GatewayHttpError(
      400,
      'MALFORMED_REQUEST',
      'Field "deviceId" must be 8-128 characters using letters, numbers, ".", "_", ":", or "-".'
    );
  }

  const clientVersion = rawObj.clientVersion;
  if (typeof clientVersion !== 'string' || !CLIENT_VERSION_REGEX.test(clientVersion)) {
    throw new GatewayHttpError(
      400,
      'MALFORMED_REQUEST',
      'Field "clientVersion" must follow semantic versioning (e.g. 1.0.0).'
    );
  }

  let payload: Record<string, unknown> | undefined;
  if (rawObj.payload !== undefined) {
    if (
      rawObj.payload === null ||
      typeof rawObj.payload !== 'object' ||
      Array.isArray(rawObj.payload)
    ) {
      throw new GatewayHttpError(
        400,
        'MALFORMED_REQUEST',
        'Field "payload", when provided, must be a JSON object.'
      );
    }
    payload = rawObj.payload as Record<string, unknown>;
  }

  return {
    action: action as GatewayRequestAction,
    deviceId,
    clientVersion,
    ...(payload !== undefined ? { payload } : {}),
  };
}

/**
 * Validates POST /api/v1/trial/handoff request bodies with a strict field allowlist.
 * Explicitly rejects any client-supplied Telegram user ID, initData, fp160, kid, exp,
 * attemptId, or other unexpected fields so the Worker never trusts untrusted identity claims.
 */
export function validateTrialHandoffRequestBody(
  rawObj: Record<string, unknown>
): TrialHandoffRequestBody {
  const allowedKeys = new Set(['purpose', 'deviceId', 'clientVersion']);
  for (const key of Object.keys(rawObj)) {
    if (!allowedKeys.has(key)) {
      throw new GatewayHttpError(
        400,
        'MALFORMED_REQUEST',
        `Unexpected request field: ${key}.`
      );
    }
  }

  if (rawObj.purpose !== 'trial_activation') {
    throw new GatewayHttpError(
      400,
      'MALFORMED_REQUEST',
      'Field "purpose" must be "trial_activation".'
    );
  }

  const deviceId = rawObj.deviceId;
  if (typeof deviceId !== 'string' || !DEVICE_ID_REGEX.test(deviceId)) {
    throw new GatewayHttpError(
      400,
      'MALFORMED_REQUEST',
      'Field "deviceId" must be 8-128 characters using letters, numbers, ".", "_", ":", or "-".'
    );
  }

  const clientVersion = rawObj.clientVersion;
  if (typeof clientVersion !== 'string' || !CLIENT_VERSION_REGEX.test(clientVersion)) {
    throw new GatewayHttpError(
      400,
      'MALFORMED_REQUEST',
      'Field "clientVersion" must follow semantic versioning (e.g. 1.0.0).'
    );
  }

  return {
    purpose: 'trial_activation',
    deviceId,
    clientVersion,
  };
}
