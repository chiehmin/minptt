const PUSH_BARE_TIME_RE = /^(?:\d{1,2}\/\d{1,2}(?:\/\d{4})?\s+)?\d{1,2}:\d{2}$/;
const PUSH_PREFIX_MD_TIME_RE = /^(.+?)\s+(\d{1,2}\/\d{1,2}(?:\/\d{4})?\s+\d{1,2}:\d{2})$/;
const PUSH_PREFIX_HM_TIME_RE = /^(.+?)\s+(\d{1,2}:\d{2})$/;
const PUSH_IP_LITERAL_RE =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}|[0-9a-fA-F:]*:[0-9a-fA-F:]*:[0-9a-fA-F:]*)$/;

export function splitPushIpAndTime(ipDatetime: string): { ip: string | null; time: string } {
  const trimmed = ipDatetime.trim();
  if (!trimmed) return { ip: null, time: '' };
  if (PUSH_BARE_TIME_RE.test(trimmed)) {
    return { ip: null, time: trimmed };
  }
  const mdMatch = PUSH_PREFIX_MD_TIME_RE.exec(trimmed);
  if (mdMatch && mdMatch[1].trim()) {
    return { ip: mdMatch[1].trim(), time: mdMatch[2].trim() };
  }
  const hmMatch = PUSH_PREFIX_HM_TIME_RE.exec(trimmed);
  if (hmMatch && hmMatch[1].trim()) {
    return { ip: hmMatch[1].trim(), time: hmMatch[2].trim() };
  }
  return { ip: null, time: trimmed };
}

export function isValidPushIp(raw: string): boolean {
  if (!PUSH_IP_LITERAL_RE.test(raw)) return false;
  if (raw.includes(':')) return true;
  const parts = raw.split('.');
  return parts.length === 4 && parts.every((p) => {
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

export interface SameIpGroup {
  /** 1-based ordinal in order of first appearance (only assigned when >= 2 distinct IDs share the IP). */
  index: number;
  /** First-seen raw IP string for display. */
  ip: string;
  /** Distinct userIds sharing this IP (case-insensitive deduplicated, first-seen casing preserved). */
  userIds: string[];
}

export interface PushIpEntry {
  userId: string;
  ipDatetime: string;
  isDeleted?: boolean;
  isRemoved?: boolean;
}

export const EMPTY_SAME_IP_GROUPS: ReadonlyMap<string, SameIpGroup> = new Map();

/**
 * Groups pushes by normalized IPv4/IPv6 address in a single O(N) pass and returns
 * only IPs shared by 2 or more distinct user IDs (case-insensitive).
 * Note: shared Wi-Fi, office/campus NAT, and carrier CGNAT can also produce identical IPs.
 */
export function buildSameIpGroups(
  pushes: ReadonlyArray<PushIpEntry>,
): ReadonlyMap<string, SameIpGroup> {
  if (pushes.length < 2) return EMPTY_SAME_IP_GROUPS;

  const buckets = new Map<string, { ip: string; seenUsers: Set<string>; userIds: string[] }>();
  for (let i = 0; i < pushes.length; i++) {
    const p = pushes[i];
    if (p.isDeleted || p.isRemoved) continue;
    const rawUser = p.userId.trim();
    if (!rawUser) continue;
    const { ip } = splitPushIpAndTime(p.ipDatetime);
    if (!ip || !isValidPushIp(ip)) continue;

    const ipKey = ip.toLowerCase();
    const userLower = rawUser.toLowerCase();
    let bucket = buckets.get(ipKey);
    if (!bucket) {
      bucket = { ip, seenUsers: new Set([userLower]), userIds: [rawUser] };
      buckets.set(ipKey, bucket);
    } else if (!bucket.seenUsers.has(userLower)) {
      bucket.seenUsers.add(userLower);
      bucket.userIds.push(rawUser);
    }
  }

  let result: Map<string, SameIpGroup> | null = null;
  let nextIndex = 1;
  for (const [ipKey, bucket] of buckets) {
    if (bucket.userIds.length >= 2) {
      if (!result) result = new Map();
      result.set(ipKey, {
        index: nextIndex++,
        ip: bucket.ip,
        userIds: bucket.userIds,
      });
    }
  }
  return result ?? EMPTY_SAME_IP_GROUPS;
}
