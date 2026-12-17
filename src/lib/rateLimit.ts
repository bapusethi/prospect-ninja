type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

/** Takes `cost` units (default 1) from the bucket, or none when they don't all fit. */
export function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  cost = 1,
): boolean {
  const now = Date.now();
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    if (cost > limit) {
      return false;
    }
    buckets.set(key, { count: cost, resetAt: now + windowMs });
    return true;
  }
  if (existing.count + cost > limit) {
    return false;
  }
  existing.count += cost;
  return true;
}

/** Drops a bucket in this instance (e.g. `login:{email}` after a password reset). */
export function clearRateLimit(key: string): void {
  buckets.delete(key);
}
