import { timingSafeEqual } from 'node:crypto';

export function downloadTokenMatches(provided, expected) {
  if (!expected) return true;
  const given = String(provided ?? '');
  const wanted = String(expected);
  if (given.length !== wanted.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(wanted));
}

export function createDailyQuota({ limit = 0, now = () => Date.now() } = {}) {
  const counts = new Map();

  const dayKey = () => new Date(now()).toISOString().slice(0, 10);

  const prune = (day) => {
    if (counts.size < 5000) return;
    for (const [key, entry] of counts) {
      if (entry.day !== day) counts.delete(key);
    }
  };

  return {
    limit,
    status(key) {
      if (!limit) return { used: 0, limit: 0, remaining: Number.POSITIVE_INFINITY };
      const day = dayKey();
      const entry = counts.get(key);
      const used = entry?.day === day ? entry.count : 0;
      return { used, limit, remaining: Math.max(0, limit - used) };
    },
    consume(key) {
      if (!limit) return true;
      const day = dayKey();
      const entry = counts.get(key);
      const used = entry?.day === day ? entry.count : 0;
      if (used >= limit) return false;
      counts.set(key, { day, count: used + 1 });
      prune(day);
      return true;
    },
  };
}
