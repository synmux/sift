import { countOf } from "../core/logging.js";
import { log } from "../core/loggers.js";
import { normalize } from "../core/mail.js";
import { knownCategory } from "./categories.js";
import { jevModel } from "./jev.js";
import { isLmStudioToken } from "./lm-studio.js";
import { isSortingError, sortingError } from "./problem.js";
import { defaultSettings, parseSettings } from "./settings.js";

/**
 * @typedef {object} AskOptions
 * @property {string} model
 * @property {string} [apiKey]
 * @property {string} preferences The user's own rules, or nothing.
 * @property {boolean} thinking Whether the model may think before it answers.
 *   Only for a language model on this computer.
 * @property {AbortSignal} signal
 */

/**
 * @typedef {object} Provider Something that runs a model.
 * @property {number} batchSize How many emails to ask about at once.
 * @property {number} [concurrency] Set by a provider that asks about each
 *   email in a request of its own: how many requests it makes at once. Its
 *   answers are final, as asking again alone would ask the same question.
 * @property {(messages: import("../core/mail.js").Message[], options: AskOptions) => Promise<(import("./categories.js").Category | null)[]>} ask
 *   A category for each message, in order, or null where the model gave none.
 *   A provider with `concurrency` may fail part of the way. If so, it can put
 *   the answers so far on the error, as a non-enumerable `answers`: a sparse
 *   array, by position.
 */

/**
 * @typedef {object} SortingState What the page needs to know.
 * @property {boolean} enabled
 * @property {Record<string, import("./categories.js").Category>} categories By
 *   message id.
 * @property {number} sorted How many messages are dealt with, failed or not.
 * @property {number} total
 * @property {number} failed How many of them the model gave no category.
 * @property {{ code: string, message: string } | null} problem What stopped
 *   sorting, if something did.
 */

/** @typedef {import("./settings.js").SortingSettings["provider"]} ProviderName */

/** @typedef {"claude" | "jev"} RemoteName A provider that sends mail away. */

/**
 * @typedef {object} Keys What some providers need. Encrypted, as the agreement
 *   names an account.
 * @property {string} [claudeKey]
 * @property {string} [jevKey]
 * @property {string} [lmStudioToken] Absent unless the user turned it on.
 * @property {{ provider: RemoteName, account: string, disclosure: number }} [agreed]
 *   Which provider the user agreed may have whose mail, and what they were told
 *   it would get.
 */

/**
 * The version of what the page says is sent: `#disclosure` in `ui/sorting.js`.
 * Raise it when more is sent, as an earlier agreement doesn't cover that.
 */
const disclosure = 3;

/**
 * Whether a key could be sent in a header. Anything else would make `fetch`
 * fail with an error that quotes the header.
 *
 * @param {unknown} key
 */
const isKey = (key) =>
  typeof key === "string" && /^[\x21-\x7e]{1,500}$/.test(key);

/**
 * @typedef {object} KeyRules How a provider's key is kept.
 * @property {"claudeKey" | "jevKey" | "lmStudioToken"} keyField Where its key
 *   is kept, and the field of a change that replaces it.
 * @property {"forgetClaudeKey" | "forgetJevKey" | "forgetLmStudioToken"} forgetField
 *   The field of a change that forgets its key.
 * @property {(key: unknown) => boolean} isValid Whether a key could be used.
 * @property {import("./problem.js").SortingProblem} invalid
 */

/**
 * @typedef {object} Consent What a provider that sends mail away also needs.
 * @property {import("./problem.js").SortingProblem} missing
 * @property {import("./problem.js").SortingProblem} consent
 */

/** @typedef {KeyRules & Consent} Remote */

/**
 * The providers that send mail to another company. Each needs the user's own
 * key, and their agreement for the account whose mail it gets.
 *
 * @type {Record<RemoteName, Remote>}
 */
const remoteProviders = {
  claude: {
    keyField: "claudeKey",
    forgetField: "forgetClaudeKey",
    isValid: isKey,
    missing: "claude_key_missing",
    invalid: "claude_key_invalid",
    consent: "claude_consent_needed",
  },
  jev: {
    keyField: "jevKey",
    forgetField: "forgetJevKey",
    isValid: isKey,
    missing: "jev_key_missing",
    invalid: "jev_key_invalid",
    consent: "jev_consent_needed",
  },
};

/**
 * Every provider that can be given a key. LM Studio works without one, unless
 * the user made it ask, and its token goes no further than this computer.
 *
 * @type {Partial<Record<ProviderName, KeyRules>>}
 */
const keyedProviders = {
  ...remoteProviders,
  lmStudioChat: {
    keyField: "lmStudioToken",
    forgetField: "forgetLmStudioToken",
    isValid: isLmStudioToken,
    invalid: "lm_studio_token_invalid",
  },
};

/** @type {KeyRules["keyField"][]} */
const keyFields = Object.values(keyedProviders).map(({ keyField }) => keyField);

/**
 * What a provider needs if it sends mail away, or undefined if it doesn't.
 *
 * @param {ProviderName} provider
 * @returns {Remote | undefined}
 */
const remoteOf = (provider) =>
  Object.hasOwn(remoteProviders, provider)
    ? remoteProviders[/** @type {RemoteName} */ (provider)]
    : undefined;

/**
 * The key a provider would be given, if it takes one and there is one.
 *
 * @param {ProviderName} provider
 * @param {Keys} keys
 */
const keyFor = (provider, keys) => {
  const rules = keyedProviders[provider];
  return rules ? keys[rules.keyField] : undefined;
};

/**
 * Whether the user agreed that this provider may have this account's mail.
 *
 * @param {Keys} keys
 * @param {ProviderName} provider
 * @param {string | null} account
 */
const hasAgreed = (keys, provider, account) =>
  Boolean(account) &&
  keys.agreed?.provider === provider &&
  keys.agreed.account === account &&
  keys.agreed.disclosure === disclosure;

/**
 * Whether two sets of keys are the same.
 *
 * @param {Keys} first
 * @param {Keys} second
 */
const sameKeys = (first, second) =>
  keyFields.every((field) => first[field] === second[field]) &&
  first.agreed?.provider === second.agreed?.provider &&
  first.agreed?.account === second.agreed?.account &&
  first.agreed?.disclosure === second.agreed?.disclosure;

/**
 * Only the parts of saved keys that Sift knows. A record written by an older
 * version has none of them, so it holds no keys.
 *
 * @param {any} saved
 * @returns {Keys}
 */
function readKeys(saved) {
  const { agreed } = saved ?? {};
  return {
    ...Object.fromEntries(
      Object.values(keyedProviders).flatMap(({ keyField, isValid }) =>
        isValid(saved?.[keyField]) ? [[keyField, saved[keyField]]] : [],
      ),
    ),
    ...(remoteOf(agreed?.provider) &&
      typeof agreed.account === "string" && {
        agreed: {
          provider: agreed.provider,
          account: agreed.account,
          disclosure: agreed.disclosure,
        },
      }),
  };
}

/** How many batches in a row may go without one answer before giving up. */
const maxUselessBatches = 2;
/**
 * How many messages in a row, each asked about alone, may go without an answer
 * before the rest of their batch count as failed too. The user can ask for
 * those to be tried again.
 */
const maxUselessAnswers = 5;

/**
 * The model chosen for each provider. Jev's is pinned, so it has no setting.
 *
 * @type {Record<ProviderName, (settings: import("./settings.js").SortingSettings) => string>}
 */
const modelOf = {
  ollamaChat: (settings) => settings.ollamaChatModel,
  ollamaDecision: (settings) => settings.ollamaDecisionModel,
  lmStudioChat: (settings) => settings.lmStudioChatModel,
  claude: (settings) => settings.claudeModel,
  jev: () => jevModel,
};

/**
 * The model chosen for the chosen provider.
 *
 * @param {import("./settings.js").SortingSettings} settings
 */
const modelIn = (settings) => modelOf[settings.provider](settings);

/**
 * The providers whose models can be allowed to think: the language models on
 * this computer.
 *
 * @type {string[]}
 */
export const thinkers = ["ollamaChat", "lmStudioChat"];

/**
 * Whether the chosen provider's model may think. The setting is only for some
 * providers, so it is never true of any other.
 *
 * @param {import("./settings.js").SortingSettings} settings
 */
const mayThink = ({ provider, thinking }) =>
  thinking && thinkers.includes(provider);

/**
 * Sorts unread mail into categories in the background.
 *
 * A category only labels a message on the page. Nothing here can change mail,
 * so the worst a hostile email can do is put itself, or others the model sees
 * alongside it, in the wrong place.
 *
 * @param {object} dependencies
 * @param {Pick<ReturnType<typeof import("./settings.js").createSettingsStore>, "load" | "save">} dependencies.settingsStore
 * @param {import("../auth/credential-store.js").CredentialStore<Keys>} dependencies.keyStore
 * @param {Record<import("./settings.js").SortingSettings["provider"], Provider>} dependencies.providers
 */
export function createSorter({ settingsStore, keyStore, providers }) {
  /** Off until the user's choice has been read. */
  let settings = { ...defaultSettings, enabled: false };
  /** @type {Keys} */
  let keys = {};
  /** Aborted when the settings change, as answers so far no longer apply. */
  let current = new AbortController();
  /**
   * @typedef {object} Progress
   * @property {import("../core/mail.js").RawMessage[]} messages Newest first.
   * @property {Map<string, import("./categories.js").Category | null>} results
   *   Null for a message that failed.
   * @property {Set<string>} known Ids of messages that needed no model.
   * @property {Set<string>} refused Ids of messages that got no answer even
   *   when asked about alone.
   * @property {Set<string>} retrying Ids of failed messages that the user asked
   *   to try again. That covers one run: any it doesn't reach are still failed.
   * @property {boolean} running
   * @property {SortingState["problem"]} problem
   */
  /** @type {WeakMap<import("../core/mailbox-gmail.js").Mailbox, Progress>} */
  let progressByMailbox = new WeakMap();
  /** Changes of settings run one at a time, so that the last one wins. */
  let queue = Promise.resolve();

  /**
   * Whether a message is still to be asked about, for the first time or again.
   *
   * @param {Progress} progress
   * @param {string} id
   */
  const isWaiting = ({ results, retrying }, id) =>
    !results.has(id) || retrying.has(id);

  /**
   * Give a category to each message that needs no model, so that it costs
   * nothing and goes nowhere. The user's own rules may say otherwise about
   * these, and only a model can read those.
   *
   * @param {Progress} progress
   */
  function sortKnown({ messages, results, known }) {
    if (settings.preferences) return;
    for (const message of messages) {
      if (results.has(message.id)) continue;
      const category = knownCategory(normalize(message));
      if (!category) continue;
      results.set(message.id, category);
      known.add(message.id);
    }
  }

  /**
   * Ask about a batch, then again about each message left without an answer,
   * unless the provider already asked about each alone. A model that can't
   * answer about those either is not asked about them all. Every answer is kept
   * at once, as the user may have paid for it. That includes those a provider
   * got before it failed, in `error.answers`.
   *
   * @param {import("../core/mail.js").RawMessage[]} batch
   * @param {Progress} progress
   * @returns {Promise<boolean>} Whether any message got a category.
   */
  async function sortBatch(batch, { results, refused, retrying }, signal) {
    const provider = providers[settings.provider];
    const finish = (message, category) => {
      results.set(message.id, category);
      retrying.delete(message.id);
    };
    const record = (message, category) => {
      finish(message, category);
      if (!category) refused.add(message.id);
    };
    const options = {
      model: modelIn(settings),
      apiKey: keyFor(settings.provider, keys),
      preferences: settings.preferences,
      thinking: mayThink(settings),
      signal,
    };
    const ask = async (some) => {
      let answers;
      try {
        answers = await provider.ask(some.map(normalize), options);
      } catch (error) {
        // Answers given under settings that have since changed don't apply.
        if (!signal.aborted && Array.isArray(error?.answers))
          error.answers.forEach((category, position) =>
            record(some[position], category),
          );
        throw error;
      }
      signal.throwIfAborted();
      return answers;
    };
    const asksAlone = provider.concurrency !== undefined;
    const unanswered = [];
    for (const [position, category] of (await ask(batch)).entries()) {
      const message = batch[position];
      if (category || asksAlone || batch.length === 1)
        record(message, category);
      else unanswered.push(message);
    }
    let uselessAnswers = 0;
    for (const message of unanswered) {
      if (uselessAnswers === maxUselessAnswers) {
        finish(message, null);
        continue;
      }
      const [category] = await ask([message]);
      record(message, category);
      uselessAnswers = category ? 0 : uselessAnswers + 1;
    }
    return batch.some(({ id }) => results.get(id));
  }

  /** @param {Progress} progress */
  async function run(progress, signal) {
    const { batchSize } = providers[settings.provider];
    let uselessBatches = 0;
    let reachedRefused = false;
    try {
      for (;;) {
        // Newest first. When trying again, though, those that were refused go
        // last and never share a batch with the others, or they would spoil it.
        const waiting = progress.messages.filter(({ id }) =>
          isWaiting(progress, id),
        );
        const unspoilt = waiting.filter(({ id }) => !progress.refused.has(id));
        const batch = (unspoilt.length ? unspoilt : waiting).slice(
          0,
          batchSize,
        );
        if (!batch.length || signal.aborted) return;
        // How the others fared says nothing about these. Without a new count,
        // a short batch of those could end the run before these had their turn.
        if (!unspoilt.length && !reachedRefused) {
          reachedRefused = true;
          uselessBatches = 0;
        }
        const useful = await sortBatch(batch, progress, signal);
        log.sorting.debug("Sorted {messages}", {
          messages: countOf(batch.length, "message"),
          messageCount: batch.length,
        });
        uselessBatches = useful ? 0 : uselessBatches + 1;
        if (uselessBatches === maxUselessBatches)
          throw sortingError("answers_unusable");
      }
    } catch (error) {
      // Stopping on purpose is not a problem to report.
      if (signal.aborted) return;
      const known = isSortingError(error) ? error : sortingError("unexpected");
      if (known === error)
        log.sorting.warning("Sorting stopped: {code}", { code: known.code });
      else log.sorting.error("Sorting stopped: {error}", { error });
      progress.problem = { code: known.code ?? "", message: known.message };
    } finally {
      progress.running = false;
      progress.retrying.clear();
    }
  }

  /**
   * The keys a change asks for. All are kept whichever provider is chosen, as
   * the page sends every field, including those it hides.
   *
   * @param {any} change
   * @param {import("./settings.js").SortingSettings} next Turned off if the
   *   change forgets a key that the provider it chooses can't do without.
   * @param {string | null} account
   * @returns {Keys}
   */
  function keysAfter(change, next, account) {
    /** @type {Keys} */
    const nextKeys = {};
    for (const [
      provider,
      { keyField, forgetField, isValid, invalid },
    ] of Object.entries(keyedProviders)) {
      let key = keys[keyField];
      if (change[forgetField] === true) {
        key = undefined;
        if (next.provider === provider && remoteOf(next.provider))
          next.enabled = false;
      } else if (change[keyField]) {
        const typed = String(change[keyField]).trim();
        if (isValid(typed)) key = typed;
        // An optional token that is wrong matters only to the engine it is
        // for. The page hides it for any other, which must still be a way out.
        else if (
          remoteOf(/** @type {ProviderName} */ (provider)) ||
          (next.enabled && next.provider === provider)
        )
          throw sortingError(invalid);
      }
      if (key) nextKeys[keyField] = key;
    }
    const remote = next.enabled ? remoteOf(next.provider) : undefined;
    if (remote) {
      if (!nextKeys[remote.keyField]) throw sortingError(remote.missing);
      if (change.consent !== true || !account)
        throw sortingError(remote.consent);
      nextKeys.agreed = {
        provider: /** @type {RemoteName} */ (next.provider),
        account,
        disclosure,
      };
    }
    return nextKeys;
  }

  /**
   * Stop sorting, so that nothing more is sent under the old settings, and
   * forget every category given under them.
   */
  function stop() {
    current.abort();
    current = new AbortController();
    progressByMailbox = new WeakMap();
    settings = { ...settings, enabled: false };
  }

  async function apply(change, account) {
    const next = parseSettings({
      ...change,
      preferences:
        typeof change?.preferences === "string"
          ? change.preferences.trim()
          : change?.preferences,
    });
    // Off must take effect even if a field the user can't see is refused.
    if (change?.enabled === false) await turnOff(next);
    if (!next) throw sortingError("settings_invalid");
    const nextKeys = keysAfter(change, next, account);
    // Sorting everything again would cost the user time or money for nothing.
    // A key for another provider changes nothing about the answers.
    const unchanged =
      next.enabled &&
      settings.enabled &&
      next.provider === settings.provider &&
      modelIn(next) === modelIn(settings) &&
      mayThink(next) === mayThink(settings) &&
      next.preferences === settings.preferences &&
      keyFor(next.provider, nextKeys) === keyFor(settings.provider, keys) &&
      nextKeys.agreed?.provider === keys.agreed?.provider &&
      nextKeys.agreed?.account === keys.agreed?.account &&
      nextKeys.agreed?.disclosure === keys.agreed?.disclosure;
    if (!unchanged) stop();
    try {
      await saveKeys(nextKeys);
      await write(() => settingsStore.save(next));
    } catch (error) {
      // The user wanted something else, so stay off rather than go on.
      stop();
      throw error;
    }
    settings = next;
  }

  /** @param {Keys} nextKeys */
  async function saveKeys(nextKeys) {
    if (sameKeys(nextKeys, keys)) return;
    await write(() =>
      keyFields.some((field) => nextKeys[field])
        ? keyStore.save(nextKeys)
        : keyStore.clear(),
    );
    keys = nextKeys;
  }

  /**
   * Stop sorting and save that it is off, ending any agreement to send mail
   * away. The agreement goes first, and whether or not the settings can be
   * saved, as those on disk may still say that sorting is on.
   *
   * @param {import("./settings.js").SortingSettings | null} next The settings
   *   asked for, or null if they can't be saved, to keep those in force.
   */
  async function turnOff(next) {
    stop();
    const off = { ...(next ?? settings), enabled: false };
    const { agreed, ...kept } = keys;
    try {
      if (agreed) await saveKeys(kept);
    } finally {
      await write(() => settingsStore.save(off));
      settings = off;
    }
  }

  /** Save something, without showing the user a file system's own error. */
  async function write(save) {
    try {
      await save();
    } catch (error) {
      log.sorting.error("Could not save the sorting settings: {code}", {
        code: error.code ?? error.name,
      });
      throw sortingError("not_saved");
    }
  }

  async function restoreKeys() {
    const { credentials, unreadable } = await keyStore.load();
    keys = readKeys(credentials);
    if (unreadable) log.sorting.warning("The sorting API keys are unreadable");
  }

  return {
    /** Pick up the settings from the last run of the app. */
    async restore() {
      try {
        settings = await settingsStore.load();
      } finally {
        // Without them, the next save would write over the keys it lacked.
        await restoreKeys();
      }
    },

    /** The settings, without the API keys themselves. */
    describe: async () => ({
      ...settings,
      hasClaudeKey: Boolean(keys.claudeKey),
      hasJevKey: Boolean(keys.jevKey),
      hasLmStudioToken: Boolean(keys.lmStudioToken),
      persistent: await keyStore.isPersistent(),
    }),

    /**
     * Change the settings, and forget every category given under the old ones.
     *
     * @param {any} change From the page: every setting, `consent` to sending
     *   this account's mail to the chosen remote provider, and optionally
     *   `claudeKey`, `jevKey`, `lmStudioToken`, `forgetClaudeKey`,
     *   `forgetJevKey` or `forgetLmStudioToken`. Forgetting the key of the
     *   chosen provider also stops sorting, except with LM Studio, which can do
     *   without.
     * @param {string | null} account Whose mail the user is looking at.
     */
    configure(change, account) {
      const result = queue.then(() => apply(change, account));
      queue = result.catch(() => {});
      return result;
    },

    /**
     * Sort a mailbox's messages in the background, and report on it so far.
     *
     * @param {import("../core/mailbox-gmail.js").Mailbox} mailbox
     * @param {import("../core/mail.js").RawMessage[]} messages Newest first.
     * @param {object} options
     * @param {string | null} options.account Whose mailbox it is.
     * @param {boolean} [options.retry] Whether to try again after a problem.
     * @param {boolean} [options.retryFailed] Whether to try the failed messages
     *   again as well. That can cost money, so only the user may ask for it, and
     *   must ask again for any that were not reached.
     * @returns {SortingState}
     */
    sort(mailbox, messages, { account, retry = false, retryFailed = false }) {
      if (!settings.enabled)
        return {
          enabled: false,
          categories: {},
          sorted: 0,
          total: 0,
          failed: 0,
          problem: null,
        };
      let progress = progressByMailbox.get(mailbox);
      if (!progress) {
        progress = {
          messages: [],
          results: new Map(),
          known: new Set(),
          refused: new Set(),
          retrying: new Set(),
          running: false,
          problem: null,
        };
        progressByMailbox.set(mailbox, progress);
      }
      const { results, retrying, known } = progress;
      progress.messages = messages;
      sortKnown(progress);
      if (retry || retryFailed) progress.problem = null;
      const remote = remoteOf(settings.provider);
      if (remote) {
        const code = !keys[remote.keyField]
          ? remote.missing
          : !hasAgreed(keys, settings.provider, account)
            ? remote.consent
            : null;
        if (code)
          progress.problem = { code, message: sortingError(code).message };
      }
      // Not while something stands in the way, or a refresh after the user had
      // dealt with that would ask about these as well.
      if (retryFailed && !progress.problem)
        for (const { id } of messages)
          if (results.get(id) === null) retrying.add(id);
      if (
        !progress.running &&
        !progress.problem &&
        messages.some(({ id }) => isWaiting(progress, id))
      ) {
        progress.running = true;
        run(progress, AbortSignal.any([current.signal, mailbox.signal]));
      }
      const sorted = messages.filter(
        ({ id }) => !isWaiting(progress, id),
      ).length;
      // Too few messages to fill enough batches, but still not one answer. A
      // single message proves nothing, as the fault may be its own.
      const asked = messages.filter(({ id }) => !known.has(id));
      if (
        !progress.running &&
        !progress.problem &&
        asked.length > 1 &&
        sorted === messages.length &&
        !asked.some(({ id }) => results.get(id))
      ) {
        const { code = "", message } = sortingError("answers_unusable");
        progress.problem = { code, message };
      }
      return {
        enabled: true,
        categories: Object.fromEntries(
          messages.flatMap(({ id }) => {
            const category = results.get(id);
            return category ? [[id, category]] : [];
          }),
        ),
        sorted,
        total: messages.length,
        failed: messages.filter(
          ({ id }) => results.get(id) === null && !retrying.has(id),
        ).length,
        problem: progress.problem,
      };
    },
  };
}
