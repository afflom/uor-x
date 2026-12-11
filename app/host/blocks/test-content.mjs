// Shared by the block tests: content in the pattern of the official BLAKE3 test vectors, a repeatable generator and
// shuffle, and byte comparison.

// The official vectors (BLAKE3 repository, test_vectors/test_vectors.json) hash inputs whose byte i is i mod 251.
export const VECTOR_PATTERN = 251;

/** Content of `length` bytes in the official vectors' pattern. */
export function pattern(length) {
  const bytes = new Uint8Array(length);
  for (let i = 0, v = 0; i < length; i++, v = v + 1 === VECTOR_PATTERN ? 0 : v + 1) bytes[i] = v;
  return bytes;
}

// A repeatable shuffle, so a failure can be replayed: Fisher–Yates driven by a 64-bit linear congruential generator
// with Knuth's MMIX multiplier and increment (TAOCP vol. 2 §3.3.4).
const MODULUS = 2n ** 64n;
const MULTIPLIER = 6364136223846793005n;
const INCREMENT = 1442695040888963407n;

/** The generator's draws from `seed`: each call gives its next 64-bit state, a BigInt. */
export function generator(seed) {
  let state = BigInt(seed);
  return () => {
    state = (state * MULTIPLIER + INCREMENT) % MODULUS;
    return state;
  };
}

export function shuffled(items, seed) {
  const out = items.slice();
  const next = generator(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Number(next() % BigInt(i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Whether two byte arrays hold the same bytes. */
export function same(a, b) {
  return a.length === b.length && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}
