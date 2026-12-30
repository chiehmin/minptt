#!/usr/bin/env node
// Prints current PTT live-test cooldown/lockout state and rolling 1h/24h login budget.
// Zero network requests; never modifies state.
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cooldownPath = join(tmpdir(), 'minptt-ptt-live-cooldown.json');
const lockPath = join(tmpdir(), 'minptt-ptt-live.lock');
const now = Date.now();
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_RUNS_PER_HOUR = 1;
const MAX_RUNS_PER_DAY = 1;

function fmt(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return rh > 0 ? `${d}d ${rh}h` : `${d}d`;
  }
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return r > 0 ? `${m}m ${r}s` : `${m}m`;
  return `${r}s`;
}

console.log(`Cooldown file: ${cooldownPath}`);
if (!existsSync(cooldownPath)) {
  console.log('Status: READY (no prior cooldown file)');
} else {
  let state = null;
  try {
    state = JSON.parse(readFileSync(cooldownPath, 'utf8'));
  } catch (err) {
    console.log(`Status: READY (unreadable cooldown file: ${err instanceof Error ? err.message : String(err)})`);
  }
  if (state && typeof state === 'object') {
    const runs = Array.isArray(state.runTimestamps)
      ? state.runTimestamps.filter(
          (t) => typeof t === 'number' && Number.isFinite(t) && t > now - DAY_MS && t <= now + 60_000,
        )
      : typeof state.lastRunAt === 'number' &&
          Number.isFinite(state.lastRunAt) &&
          state.lastRunAt > now - DAY_MS &&
          state.lastRunAt <= now + 60_000
        ? [state.lastRunAt]
        : [];
    const runs1h = runs.filter((t) => t > now - HOUR_MS).length;
    const remaining = (state.blockedUntil || 0) - now;
    console.log(`Kind: ${state.kind}`);
    console.log(`Last run: ${state.lastRunAt ? new Date(state.lastRunAt).toISOString() : 'none'}`);
    console.log(
      `Cooldown/Lockout: ${remaining > 0 ? `ACTIVE (${fmt(remaining)} remaining, until ${new Date(state.blockedUntil).toISOString()})` : 'expired'}`,
    );
    if (state.reason) console.log(`Reason: ${state.reason}`);
    console.log(
      `Rolling budget: 1h=${runs1h}/${MAX_RUNS_PER_HOUR}, 24h=${runs.length}/${MAX_RUNS_PER_DAY}`,
    );
  }
}

if (existsSync(lockPath)) {
  console.log(`Lock file: PRESENT (${readFileSync(lockPath, 'utf8').trim()})`);
} else {
  console.log('Lock file: none');
}
