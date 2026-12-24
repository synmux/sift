import { log } from "../core/loggers.js";

/**
 * @typedef {object} Credentials
 * @property {import("./google-oauth.js").GoogleClient & { projectId?: string | null }} [client]
 *   The user's own client. Absent when they use the built-in one.
 * @property {string} [refreshToken]
 * @property {string} [account]
 */

/**
 * @typedef {object} Cipher Encryption tied to this user on this computer.
 * @property {() => Promise<boolean>} available
 * @property {(text: string) => Promise<Uint8Array>} encrypt
 * @property {(bytes: Buffer) => Promise<{ text: string, shouldReEncrypt: boolean }>} decrypt
 */

/**
 * @template [Secrets=Credentials]
 * @typedef {object} CredentialStore
 * @property {() => Promise<{ credentials: Secrets, unreadable: boolean }>} load
 * @property {(credentials: Secrets) => Promise<void>} save
 * @property {() => Promise<void>} clear
 * @property {() => Promise<boolean>} isPersistent Whether credentials outlive
 *   the app.
 */

/**
 * Keeps credentials encrypted in one slot of `secrets.json`. Where the system
 * offers no encryption they stay in memory instead: they are never written
 * unprotected.
 *
 * @template {object} [Secrets=Credentials]
 * @param {{ slot: import("../core/stores.js").Slot, cipher: Cipher }} options
 * @returns {CredentialStore<Secrets>}
 */
export function createCredentialStore({ slot, cipher }) {
  /** @type {Secrets | null} */
  let memory = null;
  let queue = Promise.resolve();
  const none = /** @type {Secrets} */ ({});

  /** Changes run one at a time, so that the last one asked for wins. */
  const enqueue = (work) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };

  async function write(credentials) {
    if (!(await cipher.available())) {
      memory = credentials;
      // Whatever an earlier run saved is out of date now.
      slot.remove();
      return;
    }
    const bytes = await cipher.encrypt(JSON.stringify(credentials));
    slot.write(Buffer.from(bytes).toString("base64"));
    memory = null;
  }

  const save = (credentials) => enqueue(() => write(credentials));

  return {
    async load() {
      if (memory) return { credentials: memory, unreadable: false };
      const saved = slot.read();
      if (saved === undefined) return { credentials: none, unreadable: false };
      try {
        const { text, shouldReEncrypt } = await cipher.decrypt(
          Buffer.from(saved, "base64"),
        );
        const credentials = JSON.parse(text);
        if (shouldReEncrypt)
          await save(credentials).catch((error) => {
            log.oauth.warning("Could not re-encrypt credentials: {code}", {
              code: error.code,
            });
          });
        return { credentials, unreadable: false };
      } catch {
        // Another computer's secrets, a reset keychain, or damage.
        return { credentials: none, unreadable: true };
      }
    },
    save,
    clear: () =>
      enqueue(async () => {
        memory = null;
        slot.remove();
      }),
    isPersistent: () => cipher.available(),
  };
}
