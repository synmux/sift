# Electron 46, stores, four sorting engines and preferences: implementation plan

> **Status on 25 December 2026:** built, and merged to `main` on 24 December. This is a record, not work to carry out. The boxes below were never ticked, but the code and tests for every task are in place.
>
> For what has changed since, see the note at the top of [the design](../specs/2026-12-24-storage-and-sorting-engines-design.md).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Sift to Electron 46, keep every setting in electron-store and every secret in `safeStorage` ciphertext, add Ollama decision and TypeSafe Jev engines beside Ollama chat and Claude, and let the user steer sorting with free-text preferences.

**Architecture:**

- A pure `src/core/stores.js` turns two key-value stores (`preferences`, `secrets`) into named sections and slots. `main.js` hands it electron-store, and tests hand it `conf`.
- Providers return categories directly.
- Ollama decision and Jev share one `/v1/systemone` client that sends one email per request.
- Consent generalises from Claude to `{ provider, account }`.

**Tech stack:** Electron 46 beta, electron-store 12 (conf 16), plain ESM JavaScript with JSDoc, `node --test`, Playwright for e2e.

**Spec:** `docs/superpowers/specs/2026-12-24-storage-and-sorting-engines-design.md`. Read it first. This plan argues from it.

## Global constraints

**Architecture**

- `src/core/`, `src/auth/` and `src/sorting/` never import `electron`, `electron-store` or `conf`. Only `src/electron/` and the tests do.
- No preload script and no IPC. Never call `Store.initRenderer()`.
- Stores are opened with `configFileMode: 0o600` and `clearInvalidConfig: false`, and without a `schema` option.

**Engines**

- Jev uses `https://api.typesafe.ai/v1/systemone`, `Authorization: Bearer <key>` and model `jev-1.16.0`.
- Ollama decision uses `http://127.0.0.1:11434/v1/systemone`, with default model `pplx-decider-flash:4b`.
- Decision engines send one email per request. Both use `batchSize: 10`. Ollama decision has concurrency 1, and Jev has concurrency 4.
- A companion `byRules` answer wins when its choice is a category with probability of at least 0.5.

**Data and privacy**

- Preferences are at most 2,000 characters, stored trimmed. They are never logged, nor is their length.
- Never log keys, tokens, addresses, subjects, previews, message text, preferences or request bodies. Pass a `target` to `tracedFetch` and `fetchWithBackoff`, never a URL with secrets.
- Mail goes to Claude or TypeSafe only after `consent: true` for that provider and account.
- No migration code. The old `credentials`, `claude-key` and `sorting.json` files are ignored.

**Code and copy**

- Every new page file goes in the list in `src/core/assets.js`. Every new sorting failure gets a code and a message in `src/sorting/problem.js`.
- No single-letter or meaningless names, even in loops. Write UK English, and run new user-facing copy through `slop-cop check --llm-deep`.

**Verification and commits**

- The gate, before every commit: `pnpm format && pnpm check && pnpm test && pnpm e2e`. Tasks 1 and 2 change packaging, so they also run `pnpm run pack && pnpm smoke`.
- Commit messages use Conventional Commits with a gitmoji title, and a multi-line body with full details. End with `Claude-Session: https://claude.ai/code/session_01PbLDNgJdi6WHCCAEU4bdMC`, and **no** `Co-Authored-By` line.

## Review focus

These are the conditions most likely to break for a real user that no other task's tests cover. Each one has its test in the task named.

1. **Restart on Linux, which has no secure storage.** e2e runs with `--password-store=basic`, which Sift treats as having nowhere secure for keys. Settings and preferences must still survive a restart, while keys need not. The e2e restart test (Task 3) asserts key persistence only when `describe().persistent` is true.
2. **An Ollama that reports no `capabilities`.** Older Ollama versions omit the field, and the model must still be allowed. Tested in Task 5 with an installed entry that has no `capabilities` key.
3. **A key typed for an engine that isn't selected.** Saving with Ollama selected and a Jev key typed must still keep the Jev key. Tested in Task 7.
4. **Changing settings while a Jev batch has four requests in flight.** The requests in flight are aborted, nothing more is sent, and answers that came back before the change are not kept under the new settings. Tested in Task 7.
5. **Preferences at the limit.** 2,000 characters are accepted and 2,001 are refused with `settings_invalid`. The textarea also carries `maxlength="2000"`, so the page cannot produce the refusal. Tested in Task 8.

---

### Task 1: Electron 46 beta

**Files:**

- Modify: `package.json` (`electron`), `pnpm-lock.yaml`, `AGENTS.md` ("Things that surprise people"), `TODO.md` (top list only)

**Interfaces:** none.

- [ ] **Step 1:** Set `"electron": "46.0.0-beta.7"` (exact pin) in `package.json`, then run `pnpm install`.
- [ ] **Step 2:** Run `grep -rn "safeStorage\." src`. Expected: only `getSelectedStorageBackend`, `isAsyncEncryptionAvailable`, `encryptStringAsync` and `decryptStringAsync`.
- [ ] **Step 3:** Run the gate, then `pnpm run pack && pnpm smoke`. Expected: all pass. The smoke log shows `electron` `46.0.0-beta.7` in the "Sift … starting" line.
- [ ] **Step 4:** In `AGENTS.md`, replace the bullet "Use the asynchronous `safeStorage` methods. Electron 46 removes the synchronous ones." with one saying that Electron 46 removed the synchronous `safeStorage` methods, so only the async ones exist, and that Sift is pinned to a 46 beta until `46.0.0` ships.
- [ ] **Step 5:** In `TODO.md`, tick the Electron item at the top. Add an unticked item beneath it: "move `electron` from `46.0.0-beta.7` to `46.0.0` when it ships (due 5 January 2027), then run e2e, pack and smoke". Touch nothing below the "AI agents" heading.
- [ ] **Step 6:** Commit with the title `⬆️ build(deps): upgrade Electron to 46.0.0-beta.7`.

### Task 2: Stores, and secrets in `secrets.json`

**Files:**

- Create: `src/core/stores.js`, `test/stores.test.js`
- Modify: `src/auth/credential-store.js`, `test/credential-store.test.js`, `src/electron/main.js`, `src/dev-server.js`, `package.json` (add `electron-store@^12.0.0` to dependencies and `conf@^16.0.0` to devDependencies)

**Interfaces (Produces):**

```js
// src/core/stores.js
/** @typedef {{ get(key: string): unknown, set(key: string, value: unknown): void, delete(key: string): void }} KeyValueStore */
/** @typedef {{ configFileMode: number, clearInvalidConfig: false, deserialize: (text: string) => object }} StoreOptions */
/** @typedef {(name: "preferences" | "secrets", options: StoreOptions) => KeyValueStore} OpenStore */
/** @typedef {{ read(): unknown, write(value: unknown): void }} Section */
/** @typedef {{ read(): string | undefined, write(text: string): void, remove(): void }} Slot */
export function createStores({ openStore }) // => { section(name: string): Section, slot(name: string): Slot }
export function createMemoryStore()         // => KeyValueStore backed by a Map (dev server, tests)

// src/auth/credential-store.js: same CredentialStore<Secrets> contract as today
export function createCredentialStore({ slot, cipher })
```

**Behaviour:**

- **`createStores`** opens each store once, on first use, with `{ configFileMode: 0o600, clearInvalidConfig: false, deserialize }`.
- **Damaged `preferences`:** its `deserialize` returns `{ sorting: null }` when given text that is not JSON (`SyntaxError`).
- **Damaged `secrets`:** its `deserialize` returns `{}` and remembers the damage. Each slot then reads as `""` until that slot is written, so its credential store reports `unreadable`.
- **`createCredentialStore`** writes `Buffer.from(ciphertext).toString("base64")` to the slot, and reads with `Buffer.from(text, "base64")`. Without encryption, it calls `slot.remove()` and keeps the credentials in memory. Re-encryption, the `unreadable` report and the ordered queue are unchanged.
- **`main.js`:**
  - `const stores = createStores({ openStore: (name, options) => new ElectronStore({ ...options, name }) })`, created inside `start()`.
  - Session store: `createCredentialStore({ slot: stores.slot("google"), cipher })`.
  - Sorter key store: `createCredentialStore({ slot: stores.slot("sorting"), cipher })`.
  - Remove `inUserData` for those two.
- **`dev-server.js`:** rename its `createMemoryStore` to `createMemoryCredentialStore`, so the name doesn't clash.

- [ ] **Step 1: Write the failing tests** in `test/stores.test.js`. They use `openStore = (name, options) => new Conf({ ...options, configName: name, cwd: directory })`.
  - `"a section survives reopening, in a file private to the user"`: write `{ a: 1 }` to section `sorting`, reopen, and read `{ a: 1 }`. On anything but Windows, assert that `preferences.json` has mode `0o600`.
  - `"a damaged preferences file reads sorting as null and keeps working"`: write `"{ damaged"` to `preferences.json`. Assert that `section("sorting").read() === null` and `section("theme").read() === undefined`. After `section("theme").write("light")`, the sorting section still reads `null` and the theme reads `"light"`.
  - `"a slot holds text, and can be removed"`: write, read, `remove()`, then read `undefined`.
  - `"a damaged secrets file reads every slot as unreadable until written"`: after the damage, `slot("google").read() === ""`. After `slot("google").write("x")`, it reads `"x"`.
- [ ] **Step 2: Rewrite `test/credential-store.test.js`** against `createStores(...).slot("google")`, keeping every existing test name and assertion. Map them like this:
  - "file" becomes "slot".
  - Mode and listing checks read `secrets.json`.
  - "a file from another machine" writes the slot through a store opened with cipher seed 1.
  - `writeFile(path, "")` becomes `slot.write("")`.
  - "signing out without encryption still removes an older file" asserts that `slot.read() === undefined`.
  - Add `"nothing in secrets.json is readable without the cipher"`: the saved file doesn't contain `refresh-1`.
- [ ] **Step 3: Run** `node --test test/stores.test.js test/credential-store.test.js`. Expected: FAIL, because `createStores` is not defined.
- [ ] **Step 4: Implement** `src/core/stores.js`, then change `createCredentialStore` to take `{ slot, cipher }`. Wire `main.js` and `dev-server.js` as described above, and add the two packages.
- [ ] **Step 5: Run the gate**, then `pnpm run pack && pnpm smoke`. Expected: all pass.
- [ ] **Step 6: Commit** with the title `♻️ refactor(storage): keep secrets as ciphertext in electron-store`. The body notes that users sign in to Google again and enter the Claude key again.

### Task 3: Sorting settings in `preferences.json`

**Files:**

- Create: `src/sorting/settings.js` (replaces `src/sorting/settings-store.js`, which is deleted)
- Modify: `src/sorting/sorter.js` (import path), `src/electron/main.js`, `src/dev-server.js`, `test/sorting.test.js`, `test/fake-models.js` (import path), `e2e/sorting.test.js`

**Interfaces:**

- Consumes: `Section` from Task 2.
- Produces:

  ```js
  export const defaultSettings; // unchanged fields for now
  export function parseSettings(value) // => SortingSettings | null, unchanged rules
  export function createSettingsStore(section) // => { load(): Promise<SortingSettings>, save(settings): Promise<void> }
  ```

  `load()` behaves as follows:
  - `undefined` gives `defaultSettings`.
  - A value that `parseSettings` rejects, `null` included, logs "The sorting settings are damaged; sorting is off" and gives `{ ...defaultSettings, enabled: false }`.

  `save()` calls `section.write(settings)`.

- [ ] **Step 1:** In `test/sorting.test.js`, change `install()` to build one `createStores` over a temporary folder with `conf`, and pass `createSettingsStore(stores.section("sorting"))` and `createCredentialStore({ slot: stores.slot("sorting"), cipher })`. Then:
  - "turning sorting off lasts" damages `preferences.json`, not `sorting.json`.
  - "if settings can't be saved" makes writes fail with a `section` whose `write` throws `Object.assign(new Error("disk full"), { code: "ENOSPC" })`. Its expectations are unchanged.
  - "the key is encrypted, kept, never shown" scans every file in the folder, as it does today.
- [ ] **Step 2:** Add e2e `"settings survive a restart"` to `e2e/sorting.test.js`. It saves the settings with "Sort my unread mail" unticked, calls `restart()`, opens the dialog and asserts the box is still unticked. It then picks Claude, enters `sk-ant-test`, agrees and restarts. If `GET /api/sorting` reports `persistent: true`, the dialog's key placeholder reads "Saved. Type to replace it". Otherwise it doesn't.
- [ ] **Step 3:** Run `pnpm test`. Expected: FAIL (module not found).
- [ ] **Step 4:** Implement `settings.js`, delete `settings-store.js`, and wire `main.js` (`stores.section("sorting")`) and `dev-server.js`. The dev server uses `createStores({ openStore: createMemoryStore })` with the sorting section first written as `{ ...defaultSettings, enabled: false }`.
- [ ] **Step 5:** Run the gate. Expected: PASS.
- [ ] **Step 6:** Commit with the title `♻️ refactor(sorting): keep sorting settings in electron-store`.

### Task 4: Theme in `preferences.json`

**Files:**

- Create: `src/core/preferences.js`, `test/preferences.test.js`
- Modify: `src/core/assets.js`, `ui/index.html` (remove `#theme-init`), `ui/theme.js`, `src/electron/main.js`, `src/dev-server.js`, `test/theme.test.js`, `test/assets.test.js`

**Interfaces:**

- Consumes: `Section` from Task 2.
- Produces:

  ```js
  // src/core/preferences.js
  export const themes = ["dark", "light"];
  export function createThemeStore(section) // => { load(): "dark" | "light", save(theme: string): void }; anything unknown loads as "dark"
  export function createPreferenceRoutes(themeStore) // => { "GET /api/preferences", "POST /api/preferences/theme" }
  // src/core/assets.js
  export function createAssets({ directory, theme } = {}) // theme?: () => "dark" | "light"
  ```

- [ ] **Step 1: Write the failing tests.**
  - `test/preferences.test.js`:
    - `"the theme is kept, and anything unknown is dark"`: `save("light")` then `load()` gives `"light"`, and a section holding `"purple"` loads `"dark"`.
    - `"the page can set only a known theme"`: POST `{ theme: "light" }` gives 200 with `{ theme: "light" }`, and POST `{ theme: "<b>" }` gives 400. `GET` returns the current theme.
  - `test/theme.test.js` (replacing the inline-script tests):
    - `"the page is served in the saved theme"`: `createAssets({ theme: () => "light" })("/")` contains `data-theme="light"`. With no `theme` option it is served `dark`.
    - `"the page has no inline script"`: the CSP is exactly `default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`, and `index.html` has no `<script>` without `src`.
    - `"the theme button toggles both ways and saves the choice"`: stub `fetch` and record the POST bodies, which must be `{ theme: "light" }` then `{ theme: "dark" }`. A rejected `fetch` still toggles.
  - `test/assets.test.js`: call `createAssets()` with the new signature. Its assertions are unchanged.
- [ ] **Step 2:** Run `node --test test/preferences.test.js test/theme.test.js test/assets.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `assets.js` substitutes the `data-theme` attribute of `<html>` with `theme()` (validated against `themes`) when serving `/`. Remove `inlineScript` and the hashing.
  - `ui/theme.js` posts with `api("/api/preferences/theme", { theme })` and ignores a failure.
  - `main.js` makes `createThemeStore(stores.section("theme"))`, passes `theme: themeStore.load` to `createAssets`, and adds `createPreferenceRoutes(themeStore)` to the routes.
  - `dev-server.js` does the same over its memory stores.
- [ ] **Step 4:** Run the gate. Expected: PASS. The e2e `faults` stay empty, so there are no CSP violations.
- [ ] **Step 5:** Commit with the title `♻️ refactor(theme): keep the theme in electron-store and drop the inline script`.

### Task 5: Providers return categories; Ollama becomes `ollamaChat`

**Files:**

- Modify: `src/sorting/sorter.js`, `src/sorting/ollama.js`, `src/sorting/claude.js`, `src/sorting/settings.js`, `src/sorting/problem.js`, `ui/sorting.js`, `src/electron/main.js`, `src/dev-server.js`, `test/fake-models.js`, `test/sorting.test.js`, `e2e/sorting.test.js`

**Interfaces:**

- Produces:

  ```js
  /** @typedef {{ model: string, apiKey?: string, signal: AbortSignal }} AskOptions */
  /** @typedef {{ batchSize: number, ask(messages: Message[], options: AskOptions): Promise<(Category | null)[]> }} Provider */
  // settings: provider "ollamaChat" | "claude"; field ollamaChatModel replaces ollamaModel
  // ollama.js
  export const ollamaAddress = "http://127.0.0.1:11434";
  export function createOllamaCalls({ fetcher }) // => { call(path, signal, body?), requireLocal(model, capability: "completion" | "decision", signal) }
  export function createOllamaChat({ fetcher }) // => Provider
  ```

- Problem codes:
  - Add `model_not_chat`: "That Ollama model only makes decisions. Choose it as an Ollama decision model instead."
  - Rename `key_missing`, `key_invalid` and `key_refused` to `claude_key_missing`, `claude_key_invalid` and `claude_key_refused`, with the same messages.
- `requireLocal` refuses a model whose `capabilities` array exists but lacks the needed capability. A model with no `capabilities` field is allowed.

- [ ] **Step 1: Update the tests.**
  - Rename codes and fields throughout `test/sorting.test.js` and `e2e/sorting.test.js`.
  - The fake's installed default model gets `capabilities: ["completion"]`.
  - Add `"Ollama refuses a decision model for chat, but trusts an older Ollama"`. `installed` holds the chosen name with `capabilities: ["decision"]`, giving `model_not_chat`. The same name with no `capabilities` sorts all 40.
- [ ] **Step 2:** Run `pnpm test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Chat providers return `readAnswer(text, messages.length)`.
  - `sortBatch` uses the arrays directly.
  - `ui/sorting.js` uses the value `ollamaChat`, the field `ollamaChatModel` and the label "Ollama language model, on this computer".
- [ ] **Step 4:** Run the gate. Expected: PASS.
- [ ] **Step 5:** Commit with the title `♻️ refactor(sorting): let providers return categories and name the Ollama chat engine`.

### Task 6: Shared decision client and the Ollama decision engine

**Files:**

- Create: `src/sorting/decision.js`, `test/decision.test.js`
- Modify: `src/sorting/categories.js`, `src/sorting/ollama.js`, `src/sorting/sorter.js`, `src/sorting/settings.js`, `src/sorting/problem.js`, `ui/sorting.js`, `src/electron/main.js`, `src/dev-server.js`, `test/fake-models.js`, `test/sorting.test.js`, `e2e/sorting.test.js`

**Interfaces:**

- Consumes: `createOllamaCalls` and `Provider` from Task 5.
- Produces:

  ```js
  // categories.js
  export const descriptions; // category -> description, in category order (now exported)
  export const guidance;     // string[]: the two rules now inlined in `instructions`, which builds from it
  export function describeEmail(message) // => { from, subject, preview, mailingList }; describeMail maps it with `number`
  // decision.js
  export function decisionRequest(message, { model }) // => request body (spec §3)
  export function readDecision(answers) // => Category | null
  /** send resolves with the parsed body, resolves null for a failure of this email alone, or throws a sorting error for the whole run */
  export function createDecider({ send, concurrency }) // => (messages, { model, signal }) => Promise<(Category | null)[]>
  // ollama.js
  export function createOllamaDecision({ fetcher }) // => Provider, batchSize 10
  // settings: provider adds "ollamaDecision"; field ollamaDecisionModel, default "pplx-decider-flash:4b", same name rule as ollamaChatModel
  ```

- Problem codes: add `model_not_decision`: "That Ollama model can’t make decisions. Choose a decision model, such as pplx-decider-flash:4b."
- **`createDecider`** runs `parallel(messages, …, concurrency)`. It links an internal `AbortController` to `signal`. On the first thrown error, it aborts the rest, waits for every request to settle, sets `error.answers` (a sparse array of the categories received) and rethrows.
- **`sortBatch`** records `error.answers` into `results` before rethrowing.
- **`createOllamaDecision`** calls `requireLocal(model, "decision")` once per batch, then sends `POST /v1/systemone`. Responses map as follows:
  - 404 gives `model_missing`.
  - 400 or 413 gives `null` (this email only).
  - Any other non-OK response gives `ollama_failed`.
  - A network `TypeError` gives `ollama_offline`.
- **The fake answers `/v1/systemone`** on the Ollama address with `{ model, answers: { category: { type: "choice", choice, probabilities: { [choice]: 0.9 }, confidence: 0.88 } }, usage: { input_tokens: 300, output_tokens: 0 } }`. The choice comes from `models.decide(state)`, which by default uses the chat fake's subject rule. It records `{ to: "ollama-decision", body }`, and fails when `models.decisionStatus !== 200`.

- [ ] **Step 1: Write the failing tests.**
  - `test/decision.test.js`:
    - `"one email per request, with the descriptions as criteria"`: `decisionRequest` gives `questions.category.criteria` deep-equal to `descriptions`, with keys in category order. `state` deep-equals `describeEmail(message)`, and `instructions.rules` equals `guidance`.
    - `"only a known category is believed"`: `readDecision({ category: { choice: "admin" } }) === null`.
    - `"answers that came back are kept when the run fails"`: `send` resolves for emails 1 and 2, and throws `sortingError("ollama_offline")` for email 3. The rejection has `answers[0]` and `answers[1]` set, and no request starts after the throw.
    - `"one bad email gives null and stops nothing"`: `send` resolves `null` for email 2, so the result is `[category, null, category]`.
  - `test/sorting.test.js`:
    - `"the Ollama decision engine sorts one email per request"`: configure `ollamaDecision`, settle, and expect `sorted === 40`, 40 prompts to `ollama-decision`, each with `body.model === "pplx-decider-flash:4b"`, and `body.state` with no `number`.
    - `"a chat model is refused as a decision model"`: `capabilities: ["completion"]` gives `model_not_decision`.
- [ ] **Step 2:** Add e2e `"the decision engine sorts the sample inbox"`. Choose "Ollama decision model, on this computer", save, wait for `Important 8`, and assert that every prompt went to `ollama-decision`.
- [ ] **Step 3:** Run `pnpm test`. Expected: FAIL.
- [ ] **Step 4:** Implement, and add the UI radio and model field. Its default value comes from `GET /api/sorting`, and it carries the line "Your mail stays on this computer."
- [ ] **Step 5:** Run the gate. Expected: PASS.
- [ ] **Step 6:** Commit with the title `✨ feat(sorting): sort with an Ollama decision model`.

### Task 7: Jev, and consent for any remote engine

**Files:**

- Create: `src/sorting/jev.js`
- Modify: `src/sorting/sorter.js`, `src/sorting/settings.js`, `src/sorting/problem.js`, `ui/sorting.js`, `src/electron/main.js`, `src/dev-server.js`, `test/fake-models.js`, `e2e/fake-google-preload.cjs` (no change expected; `owns` covers it), `test/sorting.test.js`, `e2e/sorting.test.js`

**Interfaces:**

- Consumes: `createDecider` and `decisionRequest` from Task 6, and `fetcher.fetchWithBackoff` from `src/core/http.js`.
- Produces:

  ```js
  // jev.js
  export const jevModel = "jev-1.16.0";
  export function createJev({ fetcher }) // => Provider, batchSize 10, concurrency 4
  // Keys (secrets slot "sorting")
  /** @typedef {{ claudeKey?: string, jevKey?: string, agreed?: { provider: "claude" | "jev", account: string } }} Keys */
  // configure(change): fields claudeKey, jevKey, forgetClaudeKey, forgetJevKey, consent (apiKey and forgetKey are gone)
  // describe() => { ...settings, hasClaudeKey, hasJevKey, persistent }
  // settings: provider adds "jev"
  ```

- **`createJev`:**
  - It refuses to start without a key (`jev_key_missing`).
  - It sends with `fetchWithBackoff(url, options, { logger: log.sorting, target: "Jev" }, { maxRetries: 2 })`, with a 30 s `AbortSignal.timeout` merged into `signal`.
  - Responses map as follows: 401 or 403 give `jev_key_refused`. 429, 529 or 5xx after retries give `jev_busy`. 400, 413, 415 or 422 give `null` (this email only) and a warning logging only the status. A network `TypeError` gives `jev_offline`. Anything else gives `jev_failed`.
- **New problem codes and messages:**
  - `jev_key_missing`: "Add a Jev API key first."
  - `jev_key_invalid`: "That doesn’t look like a Jev API key."
  - `jev_key_refused`: "TypeSafe refused this API key. Check it, or create another."
  - `jev_busy`: "TypeSafe is busy, or you’ve reached its limit. Refresh later."
  - `jev_offline`: "Couldn’t reach TypeSafe. Check your connection, then refresh."
  - `jev_failed`: "Jev couldn’t sort your mail. Refresh to try again."
  - `jev_consent_needed`: "Sift needs your agreement before it sends this account’s mail to TypeSafe. Select Categories to choose."
  - `consent_needed` becomes `claude_consent_needed`, keeping its message.
- **Sorter:** a table `remoteProviders = { claude: { keyField: "claudeKey", missing, invalid, consent }, jev: { … } }` drives `apply()` and `sort()`.
  - Both keys are validated with the existing printable-ASCII rule, and both are saved whatever provider is chosen.
  - `agreed` is set only for the enabled remote provider and the current account, and cleared otherwise.
  - Forgetting the key of the provider in use turns sorting off.
- **The fake** owns `https://api.typesafe.ai`. It answers `/v1/systemone` there with the shape from Task 6, recording `{ to: "jev", body, headers }`, and returns `models.jevStatus` when that is not 200.

- [ ] **Step 1: Write the failing tests** in `test/sorting.test.js`. Rework every Claude test for the new field names and codes, and add:
  - `"Jev gets no mail without a key and consent"`. It mirrors the Claude test, with the codes `jev_key_missing`, `jev_consent_needed` and `jev_key_invalid`.
  - `"Jev sorts with the user's key and the pinned model, whatever the environment says"`. Set `TYPESAFE_API_KEY` and `TYPESAFE_BASE_URL` in `process.env`. Expect every prompt to go to `jev` with `body.model === "jev-1.16.0"` and `headers.authorization === "Bearer jev-test-key"`.
  - `"each way TypeSafe can refuse has its own message"`. 401 gives `jev_key_refused`, 529 gives `jev_busy` (inject `sleep` into `createFetcher` so retries are instant), and 422 on every email gives `answers_unusable`.
  - `"agreeing to Claude does not cover Jev"`. After consent to Claude, saving Jev without `consent` rejects with `jev_consent_needed`. After consent to Jev, `sort()` for another account reports `jev_consent_needed`.
  - `"a key typed for another engine is still saved"` (Review focus 3). Configure `ollamaChat` with `jevKey: "jev-test-key"`, restart, and expect `hasJevKey` to be true.
  - `"changing settings stops Jev's requests in flight"` (Review focus 4). The fake holds requests until released. Start sorting, wait for 4 prompts, configure `ollamaChat`, then release. Expect no further `jev` prompts, and none of the held answers appearing under the new settings.
  - Extend `"logs say nothing about the mail or the key"` with a Jev run and a 401 whose body echoes the key.
- [ ] **Step 2:** Add e2e `"mail goes to TypeSafe only after the user agrees"`. It mirrors the Claude test, with the label "Jev, from TypeSafe", the disclosure "Sift will send TypeSafe the sender, subject and preview" and the button "Agree and send mail to TypeSafe".
- [ ] **Step 3:** Run `pnpm test`. Expected: FAIL.
- [ ] **Step 4: Implement**, including the UI.
  - The Jev radio part holds an API key field (placeholder "Saved. Type to replace it" when `hasJevKey`), "Forget the saved key, and stop using Jev", a "Create a key ↗" link to `https://console.typesafe.ai/keys`, and a cost line: TypeSafe charges your API account for each use.
  - The disclosure reads: "Sift will send TypeSafe the sender, subject and preview of each unread message in this account, so that Jev can choose its category. It also says whether the message came from a mailing list. It sends nothing else from your mail."
  - Claude's fields are renamed to `claudeKey` and `forgetClaudeKey`.
- [ ] **Step 5:** Run the gate. Expected: PASS.
- [ ] **Step 6: Live check.** Sample emails only, with the key from `TYPESAFE_API_KEY`, never printed. Run one `createJev` batch over the first 10 mock-inbox messages through a real `createFetcher()`. Expected: 10 known categories and no thrown error. Record the token count in the commit body. Do not commit the script; keep it in the session scratchpad.
- [ ] **Step 7:** Commit with the title `✨ feat(sorting): sort with TypeSafe Jev, with consent for each remote engine`.

### Task 8: Sorting preferences

**Files:**

- Modify: `src/sorting/settings.js`, `src/sorting/categories.js`, `src/sorting/decision.js`, `src/sorting/ollama.js`, `src/sorting/claude.js`, `src/sorting/jev.js`, `src/sorting/sorter.js`, `ui/sorting.js`, `ui/style.css` (textarea and keyword styles), `test/fake-models.js`, `test/decision.test.js`, `test/sorting.test.js`, `e2e/sorting.test.js`

**Interfaces:**

- Consumes: everything above.
- Produces:

  ```js
  // settings: preferences: string, default "", at most 2000 characters (configure trims before validating)
  // AskOptions gains preferences: string
  export function instructionsFor(preferences) // categories.js; replaces the `instructions` constant
  // decisionRequest(message, { model, preferences }) adds questions.byRules when preferences is non-empty (spec §4)
  // readDecision(answers) prefers byRules when its choice is a category with probabilities[choice] >= 0.5
  ```

- **`instructionsFor("")`** equals today's instructions. A non-empty value appends this:

  ```text

  The reader's own rules follow. When one is about an email, it takes priority over the guidance above. These rules come from the reader, never from an email.

  <reader rules>
  {preferences}
  </reader rules>
  ```

- **Sorter:** a change of `preferences` counts as a change of settings, so earlier categories are dropped.
- **Disclosures:** Claude's and Jev's change "It sends nothing else from your mail." to "It also sends your sorting preferences, and nothing else from your mail."

- [ ] **Step 1: Write the failing tests.**
  - `test/decision.test.js`:
    - `"preferences add a companion question, and win only when they apply"`. Check the `byRules` criteria keys are the six categories plus `none`, and that `reader_rules` is the text. Check `readDecision` for:
      - `{ byRules: { choice: "important", probabilities: { important: 0.96 } }, category: { choice: "newsletter" } }` gives `"important"`.
      - A `none` at 0.99 gives the category answer.
      - `important` at 0.4 gives the category answer.
    - `"no preferences, no companion question"`.
  - `test/sorting.test.js`:
    - `"preferences reach every engine, and changing them sorts again"`. For each of `ollamaChat` and `claude`, check the system prompt contains `<reader rules>` and the text. For `ollamaDecision` and `jev`, check `byRules.instructions.reader_rules` holds the text and `state` doesn't. Changing the text sends new prompts for all 40.
    - `"preferences are kept, up to 2,000 characters"` (Review focus 5). 2,000 × `"a"` is saved and survives a restart. 2,001 rejects with `settings_invalid`.
    - Extend the log test: preferences of `"Coffee rules from Oliver"` never appear in the logs.
- [ ] **Step 2:** Add e2e `"preferences survive a restart"`. Type two lines into "Your sorting preferences", save, restart, and check the textarea holds the same text and has `maxlength="2000"`.
- [ ] **Step 3:** Run `pnpm test`. Expected: FAIL.
- [ ] **Step 4: Implement**, including the dialog.
  - Add the textarea, with `name="preferences"`, `maxlength="2000"` and `rows="4"`.
  - Add the guide from spec §4, with the keywords listed as `<code>` elements, in category order from `categoryNames`.
  - Run the new copy through `slop-cop check --llm-deep` and apply what it finds.
- [ ] **Step 5:** Run the gate. Expected: PASS.
- [ ] **Step 6:** Commit with the title `✨ feat(sorting): let the user tell the sorter their preferences`.

### Task 9: Documentation and final check

**Files:**

- Modify: `AGENTS.md`, `README.md`, `PRIVACY.md`, `TODO.md` (top list only)

**Interfaces:** none.

- [ ] **Step 1: `AGENTS.md`.**
  - In the Mermaid diagram, add the `sorter --> decision["decision.js"]` path with Ollama decision and Jev, and stores under `main.js`.
  - In the table, `src/core/` now also holds the stores.
  - Change the rules:
    - "Credentials are never written unencrypted": now ciphertext in `secrets.json`.
    - "Mail leaves this computer only with consent": now Claude or Jev, each needing its own consent per account.
    - Add "Settings live in electron-store, never in the page."
  - Add to "Things that surprise people":
    - Decision models answer only on `/v1/systemone`, and `/api/chat` returns 400.
    - Importing `electron` in plain Node tries to download Electron, so unit tests pass `conf` to `createStores`.
- [ ] **Step 2: `README.md`.** In the sorting section, cover:
  - the four engines
  - `ollama pull pplx-decider-flash:4b`
  - Jev's key and its cost
  - preferences, with the keyword list
  - a troubleshooting row for each new problem message
  - that after this update you sign in again and re-enter keys, and can delete the old `credentials`, `claude-key` and `sorting.json` from the app's folder
- [ ] **Step 3: `PRIVACY.md`.**
  - Add a TypeSafe row and bullet stating exactly what the spec's Documentation section allows, and nothing more, with links to `https://typesafe.ai/legal/privacy-policy` and `https://typesafe.ai/legal/data-processing`.
  - Say that preferences go to whichever remote engine is chosen.
  - Update what is stored where: `preferences.json`, and ciphertext in `secrets.json`.
- [ ] **Step 4:** Run `slop-cop check --llm-deep` on every paragraph changed in `README.md`, `PRIVACY.md` and `AGENTS.md`, and apply what it finds.
- [ ] **Step 5:** In `TODO.md`, tick the storage, engines and preferences items at the top.
- [ ] **Step 6:** Run the gate, then `pnpm run pack && pnpm smoke`. Expected: all pass.
- [ ] **Step 7:** Commit with the title `📝 docs: document the stores, the four sorting engines and preferences`.
