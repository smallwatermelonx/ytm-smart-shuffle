/**
 * Returns a uniform floating-point number in [0, 1), preferring Web Crypto
 * (`crypto.getRandomValues`) for high-entropy unbiased randomness and falling
 * back to `Math.random()` in environments without Web Crypto.
 */
export function cryptoRandom(): number {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return buf[0]! / 0x1_0000_0000;
  }
  return Math.random();
}

/**
 * Unbiased Fisher-Yates (Knuth) shuffle returning a new array.
 * Does not mutate the input array.
 */
export function fisherYatesShuffle<T>(
  items: readonly T[],
  rng: () => number = cryptoRandom
): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const raw = rng();
    const clamped = Number.isFinite(raw)
      ? Math.min(0.999999999999, Math.max(0, raw))
      : 0;
    const j = Math.floor(clamped * (i + 1));
    const tmp = result[i]!;
    result[i] = result[j]!;
    result[j] = tmp;
  }
  return result;
}
