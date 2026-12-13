// Minimal local type: the core is DOM-free, but `globalThis.crypto` exists in Node and browsers.
type CryptoLike = { getRandomValues(array: Uint8Array): Uint8Array };

const CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const ID_LENGTH = 10;
// Largest multiple of 36 that fits in a byte; bytes >= LIMIT are rejected to avoid modulo bias.
const LIMIT = 252;

export function newId(): string {
  const crypto = (globalThis as unknown as { crypto: CryptoLike }).crypto;
  let id = "";
  while (id.length < ID_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(ID_LENGTH * 2));
    for (const b of bytes) {
      if (b < LIMIT && id.length < ID_LENGTH) id += CHARS[b % 36]!;
    }
  }
  return id;
}
