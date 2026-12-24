// Test support only: stands in for the operating system's secret storage.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * @param {number} [seed] Ciphers with different seeds cannot read each other.
 */
export function createTestCipher(seed = 1) {
  const key = Buffer.alloc(32, seed);
  const cipher = {
    rotated: false,
    available: async () => true,
    async encrypt(text) {
      const nonce = randomBytes(12);
      const encryption = createCipheriv("aes-256-gcm", key, nonce);
      const body = Buffer.concat([
        encryption.update(text, "utf8"),
        encryption.final(),
      ]);
      return Buffer.concat([nonce, encryption.getAuthTag(), body]);
    },
    async decrypt(bytes) {
      const decryption = createDecipheriv(
        "aes-256-gcm",
        key,
        bytes.subarray(0, 12),
      );
      decryption.setAuthTag(bytes.subarray(12, 28));
      const text = decryption.update(bytes.subarray(28), undefined, "utf8");
      return {
        text: text + decryption.final("utf8"),
        shouldReEncrypt: cipher.rotated,
      };
    },
  };
  return cipher;
}
