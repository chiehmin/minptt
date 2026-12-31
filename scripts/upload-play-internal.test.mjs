import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createServiceAccountJwt,
  isChangesNotSentForReviewRejection,
  isDraftAppCompletedRejection,
  parseArgs,
  uploadPlayInternal,
} from './upload-play-internal.mjs';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const TEST_SA = {
  client_email: 'minptt-play-ci@example.iam.gserviceaccount.com',
  private_key: privateKey,
  token_uri: 'https://oauth2.googleapis.com/token',
};

describe('upload-play-internal', () => {
  it('validates CLI arguments and refuses production track', () => {
    const parsed = parseArgs([
      '--aab',
      'artifacts-aab/minptt.aab',
      '--track',
      'internal',
      '--release-name',
      '0.4.10-nightly+162',
    ]);
    expect(parsed.aab).toBe('artifacts-aab/minptt.aab');
    expect(parsed.packageName).toBe('dev.cmwang.minptt');
    expect(parsed.track).toBe('internal');
    expect(parsed.releaseName).toBe('0.4.10-nightly+162');

    expect(() => parseArgs(['--aab', 'a.aab', '--track', 'production'])).toThrow(/Refusing to upload to track "production"/);
    expect(() =>
      parseArgs(['--aab', 'a.aab', '--track', 'production', '--allow-production-draft']),
    ).toThrow(/Refusing to upload to track "production"/);
    expect(() =>
      parseArgs(['--aab', 'a.aab', '--track', 'production', '--status', 'draft']),
    ).toThrow(/Refusing to upload to track "production"/);
    const prodDraft = parseArgs([
      '--aab',
      'a.aab',
      '--track',
      'production',
      '--status',
      'draft',
      '--allow-production-draft',
      '--also-internal',
      '--release-name',
      '0.4.12',
    ]);
    expect(prodDraft).toMatchObject({
      track: 'production',
      status: 'draft',
      allowProductionDraft: true,
      alsoInternal: true,
      releaseName: '0.4.12',
    });
    expect(() => parseArgs(['--aab', 'a.aab', '--track', 'internal', '--also-internal'])).toThrow(
      /--also-internal cannot be combined with --track internal/,
    );
    expect(() => parseArgs([])).toThrow(/Missing required --aab/);
  });

  it('creates a valid RS256 JWT assertion with androidpublisher scope', () => {
    const jwt = createServiceAccountJwt(TEST_SA, 1_700_000_000);
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(payload).toMatchObject({
      iss: TEST_SA.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: TEST_SA.token_uri,
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });
  });

  it('detects draft-app and changesNotSentForReview errors accurately', () => {
    expect(
      isDraftAppCompletedRejection(
        403,
        '{"error":{"message":"Only releases with status draft may be created on draft app."}}',
      ),
    ).toBe(true);
    expect(isDraftAppCompletedRejection(500, 'draft app')).toBe(false);
    expect(
      isChangesNotSentForReviewRejection(
        400,
        '{"error":{"message":"Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true."}}',
      ),
    ).toBe(true);
  });

  it('uploads AAB and commits completed release on internal track', async () => {
    const calls = [];
    const fetchMock = vi.fn(async (url, opts = {}) => {
      calls.push({ url, method: opts.method, body: opts.body });
      if (url === TEST_SA.token_uri) {
        return new Response(JSON.stringify({ access_token: 'tok-123' }), { status: 200 });
      }
      if (url.endsWith('/edits')) {
        return new Response(JSON.stringify({ id: 'edit-99' }), { status: 200 });
      }
      if (url.includes('/bundles?uploadType=media')) {
        return new Response(JSON.stringify({ versionCode: 410162 }), { status: 200 });
      }
      if (url.endsWith('/tracks/internal')) {
        return new Response(JSON.stringify({ track: 'internal' }), { status: 200 });
      }
      if (url.endsWith('/edits/edit-99:commit')) {
        return new Response(JSON.stringify({ id: 'edit-99' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const result = await uploadPlayInternal({
      aabPath: '/tmp/fake.aab',
      releaseName: '0.4.10-nightly+162',
      notesZh: 'Nightly 自動建置',
      notesEn: 'Automated nightly build',
      serviceAccount: TEST_SA,
      fetchImpl: fetchMock,
      readFile: () => Buffer.from('FAKE_AAB_BYTES'),
      log: () => {},
    });

    expect(result).toEqual({
      editId: 'edit-99',
      versionCode: '410162',
      track: 'internal',
      status: 'completed',
    });

    const trackCall = calls.find((c) => c.url.endsWith('/tracks/internal'));
    expect(JSON.parse(trackCall.body)).toEqual({
      track: 'internal',
      releases: [
        {
          name: '0.4.10-nightly+162',
          versionCodes: ['410162'],
          status: 'completed',
          releaseNotes: [
            { language: 'zh-TW', text: 'Nightly 自動建置' },
            { language: 'en-US', text: 'Automated nightly build' },
          ],
        },
      ],
    });
  });

  it('falls back to status=draft when Play rejects completed release on a draft app', async () => {
    const trackStatuses = [];
    const fetchMock = vi.fn(async (url, opts = {}) => {
      if (url === TEST_SA.token_uri) {
        return new Response(JSON.stringify({ access_token: 'tok-draft' }), { status: 200 });
      }
      if (url.endsWith('/edits')) {
        return new Response(JSON.stringify({ id: 'edit-draft' }), { status: 200 });
      }
      if (url.includes('/bundles?uploadType=media')) {
        return new Response(JSON.stringify({ versionCode: 410163 }), { status: 200 });
      }
      if (url.endsWith('/tracks/internal')) {
        const parsed = JSON.parse(opts.body);
        trackStatuses.push(parsed.releases[0].status);
        if (parsed.releases[0].status === 'completed') {
          return new Response(
            JSON.stringify({ error: { message: 'Only releases with status draft may be created on draft app.' } }),
            { status: 403 },
          );
        }
        return new Response(JSON.stringify({ track: 'internal' }), { status: 200 });
      }
      if (url.endsWith('/edits/edit-draft:commit')) {
        return new Response(
          JSON.stringify({ error: { message: 'Changes cannot be sent for review automatically.' } }),
          { status: 400 },
        );
      }
      if (url.endsWith('/edits/edit-draft:commit?changesNotSentForReview=true')) {
        return new Response(JSON.stringify({ id: 'edit-draft' }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const result = await uploadPlayInternal({
      aabPath: '/tmp/fake.aab',
      serviceAccount: TEST_SA,
      fetchImpl: fetchMock,
      readFile: () => Buffer.from('FAKE_AAB_BYTES'),
      log: () => {},
    });

    expect(trackStatuses).toEqual(['completed', 'draft']);
    expect(result.status).toBe('draft');
  });

  it('stages a production draft release only when allowProductionDraft=true and status=draft', async () => {
    await expect(
      uploadPlayInternal({
        aabPath: '/tmp/fake.aab',
        track: 'production',
        status: 'completed',
        allowProductionDraft: true,
        serviceAccount: TEST_SA,
      }),
    ).rejects.toThrow(/restricted to draft status/);

    const calls = [];
    const fetchMock = vi.fn(async (url, opts = {}) => {
      calls.push({ url, method: opts.method, body: opts.body });
      if (url === TEST_SA.token_uri) {
        return new Response(JSON.stringify({ access_token: 'tok-prod-draft' }), { status: 200 });
      }
      if (url.endsWith('/edits')) {
        return new Response(JSON.stringify({ id: 'edit-prod-1' }), { status: 200 });
      }
      if (url.includes('/bundles?uploadType=media')) {
        return new Response(JSON.stringify({ versionCode: 412180 }), { status: 200 });
      }
      if (url.endsWith('/tracks/production')) {
        return new Response(JSON.stringify({ track: 'production' }), { status: 200 });
      }
      if (url.endsWith('/edits/edit-prod-1:commit')) {
        return new Response(JSON.stringify({ id: 'edit-prod-1' }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const result = await uploadPlayInternal({
      aabPath: '/tmp/fake.aab',
      track: 'production',
      status: 'draft',
      allowProductionDraft: true,
      releaseName: '0.4.12',
      notesZh: 'MinPtt v0.4.12 正式版',
      notesEn: 'MinPtt v0.4.12 release',
      serviceAccount: TEST_SA,
      fetchImpl: fetchMock,
      readFile: () => Buffer.from('FAKE_AAB_BYTES'),
      log: () => {},
    });

    expect(result).toEqual({
      editId: 'edit-prod-1',
      versionCode: '412180',
      track: 'production',
      status: 'draft',
    });

    const trackCall = calls.find((c) => c.url.endsWith('/tracks/production'));
    expect(JSON.parse(trackCall.body)).toEqual({
      track: 'production',
      releases: [
        {
          name: '0.4.12',
          versionCodes: ['412180'],
          status: 'draft',
          releaseNotes: [
            { language: 'zh-TW', text: 'MinPtt v0.4.12 正式版' },
            { language: 'en-US', text: 'MinPtt v0.4.12 release' },
          ],
        },
      ],
    });
  });

  it('publishes to internal track atomically alongside production draft when alsoInternal=true', async () => {
    const calls = [];
    const fetchMock = vi.fn(async (url, opts = {}) => {
      calls.push({ url, method: opts.method, body: opts.body });
      if (url === TEST_SA.token_uri) {
        return new Response(JSON.stringify({ access_token: 'tok-both' }), { status: 200 });
      }
      if (url.endsWith('/edits')) {
        return new Response(JSON.stringify({ id: 'edit-both-1' }), { status: 200 });
      }
      if (url.includes('/bundles?uploadType=media')) {
        return new Response(JSON.stringify({ versionCode: 6002310 }), { status: 200 });
      }
      if (url.endsWith('/tracks/production') || url.endsWith('/tracks/internal')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/edits/edit-both-1:commit')) {
        return new Response(JSON.stringify({ id: 'edit-both-1' }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const result = await uploadPlayInternal({
      aabPath: '/tmp/fake.aab',
      track: 'production',
      status: 'draft',
      allowProductionDraft: true,
      alsoInternal: true,
      releaseName: '0.5.9',
      notesZh: 'MinPtt v0.5.9 正式版',
      notesEn: 'MinPtt v0.5.9 release',
      serviceAccount: TEST_SA,
      fetchImpl: fetchMock,
      readFile: () => Buffer.from('FAKE_AAB_BYTES'),
      log: () => {},
    });

    expect(result).toEqual({
      editId: 'edit-both-1',
      versionCode: '6002310',
      track: 'production',
      status: 'draft',
      alsoInternal: { track: 'internal', status: 'completed' },
    });

    expect(calls.filter((c) => c.url.includes('/bundles?uploadType=media'))).toHaveLength(1);
    const prodCall = calls.find((c) => c.url.endsWith('/tracks/production'));
    const internalCall = calls.find((c) => c.url.endsWith('/tracks/internal'));
    expect(JSON.parse(prodCall.body).releases[0]).toMatchObject({
      name: '0.5.9',
      versionCodes: ['6002310'],
      status: 'draft',
    });
    expect(JSON.parse(internalCall.body).releases[0]).toMatchObject({
      name: '0.5.9',
      versionCodes: ['6002310'],
      status: 'completed',
    });
  });

  it('falls back only internal track to draft when commit rejects completed internal release on draft app', async () => {
    const internalStatuses = [];
    const fetchMock = vi.fn(async (url, opts = {}) => {
      if (url === TEST_SA.token_uri) {
        return new Response(JSON.stringify({ access_token: 'tok-both-draft' }), { status: 200 });
      }
      if (url.endsWith('/edits')) {
        return new Response(JSON.stringify({ id: 'edit-both-draft' }), { status: 200 });
      }
      if (url.includes('/bundles?uploadType=media')) {
        return new Response(JSON.stringify({ versionCode: 6002320 }), { status: 200 });
      }
      if (url.endsWith('/tracks/production')) {
        return new Response(JSON.stringify({ track: 'production' }), { status: 200 });
      }
      if (url.endsWith('/tracks/internal')) {
        internalStatuses.push(JSON.parse(opts.body).releases[0].status);
        return new Response(JSON.stringify({ track: 'internal' }), { status: 200 });
      }
      if (url.endsWith('/edits/edit-both-draft:commit')) {
        if (internalStatuses[internalStatuses.length - 1] === 'completed') {
          return new Response(
            JSON.stringify({ error: { message: 'Only releases with status draft may be created on draft app.' } }),
            { status: 403 },
          );
        }
        return new Response(JSON.stringify({ id: 'edit-both-draft' }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const result = await uploadPlayInternal({
      aabPath: '/tmp/fake.aab',
      track: 'production',
      status: 'draft',
      allowProductionDraft: true,
      alsoInternal: true,
      releaseName: '0.5.9',
      serviceAccount: TEST_SA,
      fetchImpl: fetchMock,
      readFile: () => Buffer.from('FAKE_AAB_BYTES'),
      log: () => {},
    });

    expect(internalStatuses).toEqual(['completed', 'draft']);
    expect(result.alsoInternal).toEqual({ track: 'internal', status: 'draft' });
  });
});
