// What Sift keeps between runs: settings in `preferences.json` and ciphertext
// in `secrets.json`. The library that reads and writes them is passed in,
// because importing Electron's one outside Electron tries to download Electron.

/**
 * @typedef {object} KeyValueStore
 * @property {(key: string) => unknown} get
 * @property {(key: string, value: unknown) => void} set
 * @property {(key: string) => void} delete
 */

/**
 * @typedef {object} StoreOptions
 * @property {number} configFileMode
 * @property {false} clearInvalidConfig
 * @property {(text: string) => object} deserialize
 */

/**
 * @typedef {(name: "preferences" | "secrets", options: StoreOptions) =>
 *   KeyValueStore} OpenStore
 */

/**
 * @typedef {object} Section One group of settings.
 * @property {() => unknown} read
 * @property {(value: unknown) => void} write
 */

/**
 * @typedef {object} Slot One secret, held as ciphertext.
 * @property {() => string | undefined} read
 * @property {(text: string) => void} write
 * @property {() => void} remove
 */

/** @param {{ openStore: OpenStore }} options */
export function createStores({ openStore }) {
  /** @type {Map<string, KeyValueStore>} */
  const opened = new Map();
  let secretsDamaged = false;
  /** Slots that have been set since the damage, so they can be trusted. */
  const rewritten = new Set();

  /**
   * What to make of each file when it is not a JSON object. Whoever wrote the
   * settings may have turned sorting off, so they must not read as merely
   * absent.
   */
  const whenDamaged = {
    preferences: () => ({ sorting: null }),
    secrets: () => {
      secretsDamaged = true;
      return {};
    },
  };

  /** @param {"preferences" | "secrets"} name */
  function open(name) {
    let store = opened.get(name);
    if (!store) {
      store = openStore(name, {
        configFileMode: 0o600,
        clearInvalidConfig: false,
        deserialize(text) {
          let contents;
          try {
            // An editor may have left a byte order mark, which is not damage.
            contents = JSON.parse(text.replace(/^\uFEFF/, ""));
          } catch (error) {
            if (error.name !== "SyntaxError") throw error;
          }
          const isObject =
            typeof contents === "object" &&
            contents !== null &&
            !Array.isArray(contents);
          return isObject ? contents : whenDamaged[name]();
        },
      });
      opened.set(name, store);
    }
    return store;
  }

  return {
    /**
     * @param {string} name
     * @returns {Section}
     */
    section: (name) => ({
      read: () => open("preferences").get(name),
      write: (value) => open("preferences").set(name, value),
    }),
    /**
     * @param {string} name
     * @returns {Slot}
     */
    slot: (name) => ({
      read() {
        // Reading is what finds the damage, so it comes first.
        const text = open("secrets").get(name);
        // Empty text decrypts to nothing, so its owner reports it unreadable.
        if (secretsDamaged && !rewritten.has(name)) return "";
        return /** @type {string | undefined} */ (text);
      },
      write(text) {
        open("secrets").set(name, text);
        rewritten.add(name);
      },
      remove() {
        open("secrets").delete(name);
        rewritten.add(name);
      },
    }),
  };
}

/**
 * A store that lasts as long as the process, for the development server and
 * tests.
 *
 * @returns {KeyValueStore}
 */
export function createMemoryStore() {
  const values = new Map();
  return {
    get: (key) => values.get(key),
    set: (key, value) => void values.set(key, value),
    delete: (key) => void values.delete(key),
  };
}
