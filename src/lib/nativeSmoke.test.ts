import { describe, expect, it } from 'vitest';
import {
  formatUploadErrorDiagnostics,
  isPttHttpBlockStatus,
  isUploadHostBlockError,
  isUploadHttpBlockStatus,
} from './nativeSmoke';

describe('nativeSmoke live-http block & upload diagnostics helpers', () => {
  it('classifies www.ptt.cc WAF/Cloudflare block HTTP statuses without masking 400/404/500', () => {
    for (const status of [403, 429, 503, 520, 521, 522, 523, 524, 525, 526]) {
      expect(isPttHttpBlockStatus(status), `status ${status}`).toBe(true);
    }
    for (const status of [200, 301, 400, 401, 404, 500, 502, 504, 527]) {
      expect(isPttHttpBlockStatus(status), `status ${status}`).toBe(false);
    }
  });

  it('classifies upload host block/outage HTTP statuses without masking client/request errors', () => {
    for (const status of [403, 412, 429, 451, 502, 503, 504, 520, 525, 526]) {
      expect(isUploadHttpBlockStatus(status), `status ${status}`).toBe(true);
    }
    for (const status of [200, 400, 401, 404, 405, 413, 415, 500, 527]) {
      expect(isUploadHttpBlockStatus(status), `status ${status}`).toBe(false);
    }
  });

  it('formats structured upload failure diagnostics cleanly across HTTP, API, and transport errors', () => {
    expect(formatUploadErrorDiagnostics(new Error('plain'))).toBe('');
    expect(formatUploadErrorDiagnostics({ code: 'UPLOAD_FAILED', data: null })).toBe('');
    expect(
      formatUploadErrorDiagnostics({
        code: 'UPLOAD_FAILED',
        data: {
          primaryProvider: 'freeimage.host',
          primaryReason: 'http_403',
          primaryStatus: 403,
          fallbackProvider: 'catbox.moe',
          fallbackReason: 'http_412',
          fallbackStatus: 412,
        },
      }),
    ).toBe('freeimage.host=http_403, catbox.moe=http_412');
    expect(
      formatUploadErrorDiagnostics({
        code: 'UPLOAD_FAILED',
        data: {
          primaryProvider: 'freeimage.host',
          primaryReason: 'api_429',
          primaryStatus: 200,
          fallbackProvider: 'catbox.moe',
          fallbackReason: 'timeout',
        },
      }),
    ).toBe('freeimage.host=api_429 (HTTP 200), catbox.moe=timeout');
  });

  it('marks uploadImage failure as upload_host block only when BOTH providers report block/outage statuses', () => {
    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'http_403',
          primaryStatus: 403,
          fallbackReason: 'http_412',
          fallbackStatus: 412,
        },
      }),
    ).toBe(true);

    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'api_429',
          primaryStatus: 200,
          fallbackReason: 'http_503',
          fallbackStatus: 503,
        },
      }),
    ).toBe(true);

    // Redirect-ban paired with an explicit block on the other provider (e.g. Azure IP: 301 + 412).
    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'http_301',
          primaryStatus: 301,
          fallbackReason: 'http_412',
          fallbackStatus: 412,
        },
      }),
    ).toBe(true);
    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'http_412',
          primaryStatus: 412,
          fallbackReason: 'http_302',
          fallbackStatus: 302,
        },
      }),
    ).toBe(true);

    // Client-side / contract / dual-redirect / single-provider failures must remain hard failures.
    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'http_301',
          primaryStatus: 301,
          fallbackReason: 'http_301',
          fallbackStatus: 301,
        },
      }),
    ).toBe(false);
    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'http_301',
          primaryStatus: 301,
          fallbackReason: 'http_400',
          fallbackStatus: 400,
        },
      }),
    ).toBe(false);
    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'http_400',
          primaryStatus: 400,
          fallbackReason: 'http_403',
          fallbackStatus: 403,
        },
      }),
    ).toBe(false);
    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'http_403',
          primaryStatus: 403,
          fallbackReason: 'invalid_url',
          fallbackStatus: 200,
        },
      }),
    ).toBe(false);
    expect(
      isUploadHostBlockError({
        code: 'UPLOAD_FAILED',
        data: {
          primaryReason: 'http_403',
          primaryStatus: 403,
          fallbackReason: 'network_error',
        },
      }),
    ).toBe(false);
    expect(isUploadHostBlockError({ code: 'UPLOAD_FAILED' })).toBe(false);
    expect(
      isUploadHostBlockError({
        code: 'INVALID_IMAGE_DATA',
        data: { primaryReason: 'http_403', fallbackReason: 'http_403' },
      }),
    ).toBe(false);
  });
});
