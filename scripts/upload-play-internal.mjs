#!/usr/bin/env node
/**
 * Zero-dependency Google Play Android Publisher API v3 uploader for MinPtt.
 * Uploads a signed Play Store .aab to a testing track (default: "internal"), or
 * stages a "production" draft release when explicitly invoked with
 * --track production --status draft --allow-production-draft (for v* release tags).
 * Pass --also-internal with a production draft upload to atomically publish the
 * same bundle (clean X.Y.Z version) to the "internal" testing track in one edit.
 *
 * Authentication:
 *   Reads Service Account JSON from GOOGLE_PLAY_SERVICE_ACCOUNT_JSON env var
 *   (or --service-account-file <path>) and exchanges an RS256 JWT for an OAuth2
 *   access token using Node's built-in crypto + fetch (Node 20+/24+).
 */

import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const ALLOWED_TRACKS = new Set(['internal', 'alpha', 'beta']);

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export function createServiceAccountJwt(serviceAccount, nowSec = Math.floor(Date.now() / 1000)) {
  if (!serviceAccount?.client_email || !serviceAccount?.private_key) {
    throw new Error('Service account JSON must contain client_email and private_key.');
  }
  const tokenUri = serviceAccount.token_uri || DEFAULT_TOKEN_URI;
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: PLAY_SCOPE,
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(serviceAccount.private_key));
  return `${signingInput}.${signature}`;
}

export function parseServiceAccountJson(rawOrPath) {
  if (!rawOrPath || !rawOrPath.trim()) {
    throw new Error('Missing Google Play service account credentials.');
  }
  const trimmed = rawOrPath.trim();
  const jsonText = trimmed.startsWith('{') ? trimmed : readFileSync(resolve(trimmed), 'utf8');
  const parsed = JSON.parse(jsonText);
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error('Invalid service account JSON: missing client_email or private_key.');
  }
  return parsed;
}

export function isDraftAppCompletedRejection(statusCode, errorBody) {
  if (statusCode !== 400 && statusCode !== 403) return false;
  const text = typeof errorBody === 'string' ? errorBody : JSON.stringify(errorBody || '');
  return /only releases with status draft may be created on draft app|draft app/i.test(text);
}

export function isChangesNotSentForReviewRejection(statusCode, errorBody) {
  if (statusCode !== 400 && statusCode !== 403) return false;
  const text = typeof errorBody === 'string' ? errorBody : JSON.stringify(errorBody || '');
  return /changesNotSentForReview|cannot be sent for review automatically/i.test(text);
}

export function parseArgs(argv) {
  const args = {
    aab: '',
    packageName: 'dev.cmwang.minptt',
    track: 'internal',
    releaseName: '',
    notesZh: '',
    notesEn: '',
    serviceAccountFile: '',
    status: 'completed',
    allowProductionDraft: false,
    alsoInternal: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--aab' && next) {
      args.aab = next;
      i += 1;
    } else if (flag === '--package-name' && next) {
      args.packageName = next;
      i += 1;
    } else if (flag === '--track' && next) {
      args.track = next;
      i += 1;
    } else if (flag === '--release-name' && next) {
      args.releaseName = next;
      i += 1;
    } else if (flag === '--notes-zh' && next) {
      args.notesZh = next;
      i += 1;
    } else if (flag === '--notes-en' && next) {
      args.notesEn = next;
      i += 1;
    } else if (flag === '--service-account-file' && next) {
      args.serviceAccountFile = next;
      i += 1;
    } else if (flag === '--status' && next) {
      args.status = next;
      i += 1;
    } else if (flag === '--allow-production-draft') {
      args.allowProductionDraft = true;
    } else if (flag === '--also-internal') {
      args.alsoInternal = true;
    } else {
      throw new Error(`Unknown or incomplete argument: ${flag}`);
    }
  }
  if (!args.aab) {
    throw new Error('Missing required --aab <path> argument.');
  }
  if (args.status !== 'completed' && args.status !== 'draft') {
    throw new Error(`Invalid --status "${args.status}". Expected "completed" or "draft".`);
  }
  if (args.track === 'production') {
    if (!args.allowProductionDraft || args.status !== 'draft') {
      throw new Error(
        'Refusing to upload to track "production". Production uploads require both --allow-production-draft and --status draft.',
      );
    }
  } else if (!ALLOWED_TRACKS.has(args.track)) {
    throw new Error(
      `Refusing to upload to track "${args.track}". Allowed tracks: ${Array.from(ALLOWED_TRACKS).join(', ')}.`,
    );
  }
  if (args.alsoInternal && args.track === 'internal') {
    throw new Error('--also-internal cannot be combined with --track internal.');
  }
  return args;
}

async function fetchJson(fetchImpl, url, options = {}) {
  const res = await fetchImpl(url, options);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, text, json };
}

export async function exchangeAccessToken(serviceAccount, fetchImpl = fetch) {
  const jwt = createServiceAccountJwt(serviceAccount);
  const tokenUri = serviceAccount.token_uri || DEFAULT_TOKEN_URI;
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: jwt,
  });
  const res = await fetchJson(fetchImpl, tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok || !res.json?.access_token) {
    throw new Error(`OAuth2 token exchange failed (${res.status}): ${res.text.slice(0, 500)}`);
  }
  return res.json.access_token;
}

export async function uploadPlayInternal({
  aabPath,
  packageName = 'dev.cmwang.minptt',
  track = 'internal',
  releaseName = '',
  notesZh = '',
  notesEn = '',
  status = 'completed',
  allowProductionDraft = false,
  alsoInternal = false,
  serviceAccount,
  fetchImpl = fetch,
  readFile = readFileSync,
  log = console.log,
}) {
  if (track === 'production') {
    if (!allowProductionDraft || status !== 'draft') {
      throw new Error('Production track uploads are restricted to draft status with allowProductionDraft=true.');
    }
  } else if (!ALLOWED_TRACKS.has(track)) {
    throw new Error(`Unsupported track "${track}".`);
  }
  if (alsoInternal && track === 'internal') {
    throw new Error('alsoInternal cannot be combined with track "internal".');
  }

  const aabBuffer = readFile(resolve(aabPath));
  const accessToken = await exchangeAccessToken(serviceAccount, fetchImpl);
  const authHeader = { Authorization: `Bearer ${accessToken}` };
  const apiBase = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}`;
  const uploadBase = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${encodeURIComponent(packageName)}`;

  // 1. Create edit
  const editRes = await fetchJson(fetchImpl, `${apiBase}/edits`, {
    method: 'POST',
    headers: { ...authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!editRes.ok || !editRes.json?.id) {
    throw new Error(`Failed to create Play edit (${editRes.status}): ${editRes.text.slice(0, 500)}`);
  }
  const editId = editRes.json.id;
  log(`Created Google Play edit ${editId} for ${packageName}`);

  // 2. Upload AAB bundle
  const bundleRes = await fetchJson(
    fetchImpl,
    `${uploadBase}/edits/${encodeURIComponent(editId)}/bundles?uploadType=media`,
    {
      method: 'POST',
      headers: {
        ...authHeader,
        'Content-Type': 'application/octet-stream',
      },
      body: aabBuffer,
    },
  );
  if (!bundleRes.ok || !bundleRes.json?.versionCode) {
    throw new Error(`Failed to upload AAB bundle (${bundleRes.status}): ${bundleRes.text.slice(0, 500)}`);
  }
  const versionCode = String(bundleRes.json.versionCode);
  log(`Uploaded AAB bundle (versionCode=${versionCode}, bytes=${aabBuffer.length})`);

  // 3. Assign bundle to testing track
  const releaseNotes = [];
  if (notesZh) releaseNotes.push({ language: 'zh-TW', text: notesZh.slice(0, 500) });
  if (notesEn) releaseNotes.push({ language: 'en-US', text: notesEn.slice(0, 500) });

  const buildTrackBody = (targetTrack, releaseStatus) => ({
    track: targetTrack,
    releases: [
      {
        ...(releaseName ? { name: releaseName.slice(0, 50) } : {}),
        versionCodes: [versionCode],
        status: releaseStatus,
        ...(releaseNotes.length > 0 ? { releaseNotes } : {}),
      },
    ],
  });

  const updateTrack = (targetTrack, releaseStatus) =>
    fetchJson(
      fetchImpl,
      `${apiBase}/edits/${encodeURIComponent(editId)}/tracks/${encodeURIComponent(targetTrack)}`,
      {
        method: 'PUT',
        headers: { ...authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify(buildTrackBody(targetTrack, releaseStatus)),
      },
    );

  const commitEdit = (changesNotSentForReview = false) =>
    fetchJson(
      fetchImpl,
      `${apiBase}/edits/${encodeURIComponent(editId)}:commit${changesNotSentForReview ? '?changesNotSentForReview=true' : ''}`,
      {
        method: 'POST',
        headers: authHeader,
      },
    );

  let effectiveStatus = status;
  let trackRes = await updateTrack(track, effectiveStatus);
  if (!trackRes.ok && effectiveStatus === 'completed' && isDraftAppCompletedRejection(trackRes.status, trackRes.text)) {
    log('::notice::Google Play app is still in pre-review draft state; retrying track update with status=draft.');
    effectiveStatus = 'draft';
    trackRes = await updateTrack(track, effectiveStatus);
  }
  if (!trackRes.ok) {
    throw new Error(`Failed to update track "${track}" (${trackRes.status}): ${trackRes.text.slice(0, 500)}`);
  }

  let internalStatus = alsoInternal ? 'completed' : null;
  if (alsoInternal) {
    let internalRes = await updateTrack('internal', internalStatus);
    if (!internalRes.ok && isDraftAppCompletedRejection(internalRes.status, internalRes.text)) {
      log('::notice::Google Play app is still in pre-review draft state; retrying internal track update with status=draft.');
      internalStatus = 'draft';
      internalRes = await updateTrack('internal', internalStatus);
    }
    if (!internalRes.ok) {
      throw new Error(`Failed to update track "internal" (${internalRes.status}): ${internalRes.text.slice(0, 500)}`);
    }
  }

  // 4. Commit edit (handle draft-app / changesNotSentForReview edge cases gracefully)
  let commitRes = await commitEdit(false);
  if (!commitRes.ok && isDraftAppCompletedRejection(commitRes.status, commitRes.text)) {
    let retried = false;
    if (effectiveStatus === 'completed') {
      log('::notice::Google Play rejected completed commit on draft app; falling back to status=draft.');
      effectiveStatus = 'draft';
      const retryTrack = await updateTrack(track, effectiveStatus);
      if (!retryTrack.ok) {
        throw new Error(`Failed draft track fallback (${retryTrack.status}): ${retryTrack.text.slice(0, 500)}`);
      }
      retried = true;
    }
    if (internalStatus === 'completed') {
      log('::notice::Google Play rejected completed internal commit on draft app; falling back internal track to status=draft.');
      internalStatus = 'draft';
      const retryInternal = await updateTrack('internal', internalStatus);
      if (!retryInternal.ok) {
        throw new Error(`Failed draft internal fallback (${retryInternal.status}): ${retryInternal.text.slice(0, 500)}`);
      }
      retried = true;
    }
    if (retried) {
      commitRes = await commitEdit(false);
    }
  }
  if (!commitRes.ok && isChangesNotSentForReviewRejection(commitRes.status, commitRes.text)) {
    log('::notice::Retrying Play edit commit with changesNotSentForReview=true.');
    commitRes = await commitEdit(true);
  }
  if (!commitRes.ok) {
    throw new Error(`Failed to commit Play edit (${commitRes.status}): ${commitRes.text.slice(0, 500)}`);
  }

  if (alsoInternal) {
    log(
      `Committed ${packageName} versionCode=${versionCode} to track="${track}" (status="${effectiveStatus}") and track="internal" (status="${internalStatus}")`,
    );
    return {
      editId,
      versionCode,
      track,
      status: effectiveStatus,
      alsoInternal: { track: 'internal', status: internalStatus },
    };
  }

  log(`Committed ${packageName} versionCode=${versionCode} to track="${track}" (status="${effectiveStatus}")`);
  return { editId, versionCode, track, status: effectiveStatus };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawCreds = args.serviceAccountFile || process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || '';
  const serviceAccount = parseServiceAccountJson(rawCreds);
  await uploadPlayInternal({
    aabPath: args.aab,
    packageName: args.packageName,
    track: args.track,
    releaseName: args.releaseName,
    notesZh: args.notesZh,
    notesEn: args.notesEn,
    status: args.status,
    allowProductionDraft: args.allowProductionDraft,
    alsoInternal: args.alsoInternal,
    serviceAccount,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
