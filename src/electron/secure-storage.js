import { safeStorage } from "electron";

/**
 * Encryption with a key held by the operating system: Keychain, DPAPI, or the
 * desktop's secret service. Usable once the app is ready.
 *
 * @returns {import("../auth/credential-store.js").Cipher}
 */
export const createSecureStorage = () => ({
  async available() {
    // Without a secret service, Linux falls back to a password published in
    // Chromium's source. That protects nothing, so treat it as unavailable.
    if (
      process.platform === "linux" &&
      safeStorage.getSelectedStorageBackend() === "basic_text"
    )
      return false;
    return safeStorage.isAsyncEncryptionAvailable();
  },
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  async decrypt(bytes) {
    const { result, shouldReEncrypt } =
      await safeStorage.decryptStringAsync(bytes);
    return { text: result, shouldReEncrypt };
  },
});
