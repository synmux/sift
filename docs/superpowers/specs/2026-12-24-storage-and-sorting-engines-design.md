# Electron 46, one preferences store, four sorting engines, and sorting preferences

> **Status on 25 December 2026:** built, and merged to `main` on 24 December, including the optional theme part. The move to `46.0.0` waits for its release. This is a record of the design, and `AGENTS.md` describes Sift as it is now.
>
> What differs from the text below:
>
> - The stores are in `src/core/stores.js`, not `src/electron/stores.js`. The electron-store library is passed in from `main.js`.
> - Sorting is off until the user chooses an engine, so `enabled` starts as `false`.
> - The settings dialog has an **Off** choice beside the four engines, instead of a tick box.
> - The button that opens the dialog is called **AI settings**, not **Categories**.
> - Unit tests run on Node 26, not 24, and `@types/node` is at `^26`.
> - The default language model is `gemma4:e4b-it-qat`, not `inkling-2-mini:26b-a5b-dflash2-nvfp4`.
> - There is a fifth engine, an LM Studio language model, in `src/sorting/lm-studio.js`. It can have an API token, which is kept with the keys.

## Intent

Four changes from the top of `TODO.md`, built in this order:

1. **Electron 46.** Keep up with Electron and Chromium. Sift already uses only the asynchronous `safeStorage` methods that 46 keeps.
2. **One place for settings, one for secrets.** Today each feature writes its own file (`sorting.json`, `claude-key`, `credentials`), and the theme lives in the page's `localStorage`. Settings move to electron-store, and secrets stay encrypted with `safeStorage`. Everything the user enters survives a restart, except secrets on a computer with no secure storage, which by Sift's existing rule stay in memory.
3. **Four sorting engines.** The user picks one:
   - an Ollama language model
   - an Ollama decision model (default `pplx-decider-flash:4b`)
   - Claude
   - Jev, from TypeSafe, with the user's own API key
4. **Sorting preferences.** A free-text box ("emails from dependabot are never important") that every engine takes into account. It comes with a short guide and the category keywords.

## Decisions syn made

- **Electron:** pin `46.0.0-beta.7` now, and move to `46.0.0` when it ships. It is due 5 January 2027 (tentative, from releases.electronjs.org/schedule).
- **Settings storage:** use the `electron-store` package for settings. Secrets stay encrypted with `safeStorage`.

## Goals

- Every setting is read and written through one electron-store file, and every secret through one more, both under the user data folder.
- The four engines share one settings dialog, one consent rule and one set of problem messages.
- Jev and the Ollama decision model use one shared client for the `/v1/systemone` API.
- Sorting preferences reach every engine, through the trusted channel (instructions), never alongside the mail.
- Every change is covered by unit tests, and the end-to-end tests check that settings survive a restart.

## Non-goals

- Moving the files of earlier runs into the new stores. syn's rule is to ship breaking changes without migration code. After the upgrade, the user signs in to Google once more and enters the Claude key again. The old `credentials`, `claude-key` and `sorting.json` files are left where they are.
- Batching several emails into one decision request (measured below; no gain).
- Tuning the categories or the default prompts beyond what the new engines need.
- Anything listed below the "AI agents" heading in `TODO.md`.

## Anti-goals

These would make the work a failure even if it ran:

- A secret written to disk unencrypted, in any file.
- Mail, sorting preferences or keys in the logs.
- Mail sent to Claude or TypeSafe without the user's agreement for that account, given after the disclosure.
- The page gaining a way to change settings that skips the main process's checks. The page is untrusted, so settings cannot live in page storage.
- A decision engine reaching an action. Models only label mail.

## Constraints

- `src/core/`, `src/auth/` and `src/sorting/` never import Electron or electron-store. Stores are passed in, as today.
- No preload script and no IPC. electron-store registers one `ipcMain` listener when constructed. The page cannot reach it, because it has no preload. Never call `Store.initRenderer()`.
- Every new page file goes into `src/core/assets.js`.
- Every new failure gets a code and a message in `src/sorting/problem.js`.
- The verification gate is `pnpm format && pnpm check && pnpm test && pnpm e2e`. After the Electron bump and the new dependency, also run `pnpm run pack && pnpm smoke`.

## What was measured

All of this ran on syn's machine (Ollama 0.40.25, `pplx-decider-flash:4b` installed), using the sample inbox:

- `POST /v1/systemone` with one `choice` question works as documented. A dependabot email came back as `notification` at probability 0.89, taking 2 s cold and 0.4 to 0.6 s warm.
- `POST /api/chat` with that model returns HTTP 400. Decision models cannot be used through the chat path.
- Over 20 sample emails, one email per request and ten per request took the same time (about 0.77 s per email) and gave the same answers (20 of 20). Ten per request used about 15% fewer tokens.
- `/api/tags` lists each model's `capabilities`. Decision models list `"decision"`, and chat models list `"completion"`.
- Preferences placed in a single question's `instructions.reader_preferences` changed the answer in only 2 of 4 test cases. A newsletter stayed `newsletter` despite "Anything from The Daily Brief is important to me".
- A second question in the same request did better. It asks which category the reader's rules give, with a `none` option, and the plain question sits beside it. It got 6 of 6, including 2 cases where an unrelated rule should change nothing:
  - When a rule applied, its answer came back at 0.96–0.99.
  - When no rule applied, `none` came back at 0.97–0.99.
  - Stating the rules first, as overriding, in one question also got 6 of 6, but the changed answers were weak (0.54, 0.70).
  - Six cases is a sanity check, not a benchmark.

## Approaches considered

### Settings storage (syn chose electron-store)

| Approach                                                                                                                | Trade-off                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **electron-store for settings; secrets encrypted with `safeStorage` and kept in a second electron-store file (chosen)** | One library writes every file, atomically. One dependency (`conf`, `ajv`, `atomically` and others come with it). Writes are synchronous, which is fine for files this small. |
| Two Sift-written files with no new dependency                                                                           | Less code to depend on, but syn chose electron-store.                                                                                                                        |
| Keep the separate files                                                                                                 | Doesn't meet the TODO.                                                                                                                                                       |

**Secrets go in electron-store as ciphertext.** syn's choice said secrets "stay in safeStorage-encrypted files". This design keeps the encryption exactly as it is. The base64 ciphertext goes in a second electron-store file (`secrets.json`) instead of the hand-written `credentials` and `claude-key` files. That removes the bespoke file code and answers the TODO's complaint about "random files". The secrets file holds nothing but ciphertext.

### Decision engines (my call)

| Approach                                                                                 | Trade-off                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One shared `/v1/systemone` client over plain `fetch`, one email per request (chosen)** | Ollama and TypeSafe take the same request, so one client serves both, and the tests fake one shape. With one email per request, a hostile email can only mislead its own category. Speed and answers matched batching.                  |
| `@typesafe-ai/sdk` for Jev, with its own client for Ollama                               | Two code paths. The SDK reads `TYPESAFE_*` variables from the environment, logs bodies unredacted at debug, and compresses with zstd by default, so every one of those must be turned off. It adds retries we can write in a few lines. |
| Many emails per request, one question each                                               | Uses about 15% fewer tokens. TypeSafe's docs warn that unrelated content in `state` lowers accuracy. Lets one email influence another's answer. No faster.                                                                              |

### Theme (my call)

Move the theme into the settings store as well, so that every setting really is in one place. To avoid a flash of the wrong theme, the main process writes `data-theme` into `index.html` as it serves it. That removes the page's only inline script, and with it the script hash in the CSP. This is optional: if syn would rather keep the theme in `localStorage`, drop this part.

## Design

### 1. Electron 46

- `package.json`: change `electron` from `45.8.2` to `46.0.0-beta.7`, pinned exactly.
- Confirm that the code still uses only `isAsyncEncryptionAvailable`, `encryptStringAsync`, `decryptStringAsync` and the Linux `getSelectedStorageBackend` (still present in 46).
- Electron 46 runs Node 26.15.1 in the app. Unit tests still run on Node 24 (`mise.toml`), so `@types/node` stays at `^24` as the common subset. `engines` stays as it is.
- Run the full gate, then pack and smoke.
- In `AGENTS.md`, change the note to say that Electron 46 removed the synchronous `safeStorage` methods and that Sift is on a 46 beta until 46.0.0 ships.
- `TODO.md`: tick the item, and add an unticked one to move to `46.0.0` when it is released.

### 2. Stores

```mermaid
flowchart LR
  main["src/electron/main.js"] --> stores["src/electron/stores.js<br/>(electron-store)"]
  stores -- "preferences.json" --> prefs["settings: sorting, theme"]
  stores -- "secrets.json" --> slots["slots: google, sorting<br/>(base64 safeStorage ciphertext)"]
  slots --> cred["src/auth/credential-store.js<br/>(cipher + memory fallback)"]
  cred --> session["session.js"]
  cred --> sorter["sorter.js"]
  prefs --> sorter
  prefs --> api["theme route + served index.html"]
```

**`src/electron/stores.js`** (new) makes two electron-store instances in the user data folder:

- `preferences` (`preferences.json`)
- `secrets` (`secrets.json`)

Both have `configFileMode: 0o600` and `clearInvalidConfig: false`. They have no `schema` option, because Sift validates each part itself. A JSON schema would make a damaged file stop the app at startup instead of turning sorting off.

The module exports small adapters that `main.js` passes in:

- `section(name)` returns `{ read(): unknown, write(value): void }` for one top-level key in `preferences`.
- `slot(name)` returns `{ read(): string | undefined, write(text): void, remove(): void }` for one key in `secrets`.

If the preferences file is not valid JSON, read it as empty and mark the `sorting` section damaged, so that sorting starts off (as `settings-store.js` does today) and the user's next save replaces the file. A custom `deserialize` that catches `SyntaxError` and returns `{ sorting: null }` does this. The secrets file gets the same treatment: a damaged secrets file reads as empty, and each credential store reports `unreadable: true`.

electron-store works in plain Node when it is given an absolute `cwd`, so the unit tests use the real library with a temporary folder.

**`src/auth/credential-store.js`** keeps its contract (`load`, `save`, `clear`, `isPersistent`), the cipher and the in-memory fallback. It takes `{ slot, cipher }` instead of `{ path, cipher }`:

- It saves base64 ciphertext into the slot.
- Without encryption, it calls `slot.remove()` and keeps the credentials in memory.
- Re-encryption on `shouldReEncrypt`, the "unreadable" report and the ordered queue all stay as they are.

**Slots in `secrets.json`:**

- `google`: today's `Credentials`.
- `sorting`: `{ claudeKey?, jevKey?, agreed?: { provider, account } }`. It stays encrypted, because it names an account.

**Sections in `preferences.json`:**

- `sorting`: the settings below.
- `theme`: `"dark"` or `"light"`.

**`src/sorting/settings-store.js`** becomes `src/sorting/settings.js`:

- `defaultSettings` and `parseSettings` stay as pure validation.
- `createSettingsStore(section)` loads and saves through a section, keeping today's rules: absent means defaults, and damaged means sorting off.

**Theme:**

- `createAssets({ theme })` takes a function that returns the current theme, and serves `index.html` with `data-theme` set to it.
- The `theme-init` inline script and the CSP hash code are removed, leaving `script-src 'self'`.
- `ui/theme.js` sends the new theme with `POST /api/preferences/theme { theme }`. The main process accepts only `dark` or `light`, and `GET /api/preferences` returns it. The page updates its own `data-theme` at once, so the toggle feels instant.
- The development server keeps every setting in memory.

### 3. Sorting engines

**Settings** (`preferences.json` › `sorting`):

```js
{
  enabled: true,
  provider: "ollamaChat",        // "ollamaChat" | "ollamaDecision" | "claude" | "jev"
  ollamaChatModel: "inkling-2-mini:26b-a5b-dflash2-nvfp4",
  ollamaDecisionModel: "pplx-decider-flash:4b",
  claudeModel: "haiku",          // haiku | sonnet | opus, as today
  preferences: "",               // section 4
}
```

`ollama` becomes `ollamaChat`, because it is no longer the only Ollama engine. Breaking renames are fine, since there is no migration. Jev has no model setting, because Sift pins `jev-1.16.0`, TypeSafe's first long-term-support model. `jev-latest` still points to 1.14.

**Provider interface** (`sorter.js`): `ask(messages, { model, apiKey, preferences, signal })` now returns `(Category | null)[]` instead of raw text. Language-model providers call `readAnswer` themselves. `batchSize` stays. Decision providers also set `concurrency`, which is how many requests they make at once inside one batch.

**`src/sorting/ollama.js`:**

- It holds the shared local pieces: the address, the `/api/tags` check and the error mapping.
- `requireLocal(model, capability)` refuses a model that runs remotely (as today), a missing model (as today), and a model whose `capabilities` lack the capability that is needed. A model that lists no capabilities at all is allowed, because older Ollama versions don't report them.
- `createOllamaChat` is today's `createOllama`. It needs `"completion"`, and fails with the new code `model_not_chat`.
- `createOllamaDecision` needs `"decision"`, and fails with the new code `model_not_decision`. It calls the shared decision client at `http://127.0.0.1:11434/v1/systemone`, with `batchSize: 10` and `concurrency: 1` (Ollama runs one at a time anyway).

**`src/sorting/decision.js`** (new) is the shared `/v1/systemone` client. For each email it sends:

```js
{
  model,
  state: { from, subject, preview, mailingList },   // one email, from describeMail's fields
  questions: {
    category: {
      type: "choice",
      instructions: {
        task: "Which category fits this email?",
        rules: [/* the same guidance the language models get */],
      },
      criteria: { important: "…", personal: "…", … }, // categories.js descriptions, same order
    },
  },
}
```

- It reads `answers.category.choice`, and accepts it only if it is a known category. Anything else counts as no answer.
- When the user has preferences, it adds the companion question from section 4 to the same request.
- It runs the emails in a batch with `parallel()` from `src/core/parallel.js`, at the provider's concurrency.
- **Failures inside a batch:** every answer that came back is kept, because the user may have paid for it.
  - A failure that concerns only one email (HTTP 400, 413 or 422, or an answer that isn't a known category) gives that email `null`. It is sorted no further and blocks nothing behind it.
  - A failure that concerns every email stops the run: a refused key, busy after retries, offline, or 5xx after retries. No new requests start, any in flight are aborted, and the error is thrown with the answers so far attached (`error.answers`, a sparse array).
  - `sortBatch` in `sorter.js` records those answers before it rethrows. Language-model providers, which make one request per batch, are unaffected.
- It sets a timeout on each request: 30 s for TypeSafe, and Ollama's existing five minutes, because loading a model can take that long.
- `describeMail` is split so that one email's fields can be produced without the numbered JSON array. The language models still get the array.

**`src/sorting/jev.js`** (new) is `createJev({ fetcher })`, which calls the shared decision client:

- `https://api.typesafe.ai/v1/systemone`
- `Authorization: Bearer <key>`
- model `jev-1.16.0`
- `batchSize: 10`, `concurrency: 4`
- Like Claude, it refuses to run without a key.

Errors map as follows:

- 401 or 403: `jev_key_refused`.
- 429, 529 or 5xx: retry up to twice. Honour `retry-after` up to 10 s, otherwise back off 0.5 s then 1 s. After that, `jev_busy`.
- A network `TypeError`: `jev_offline`.
- Anything else (400, 413, 415, 422): `jev_failed`. Log only the status.

**Consent** (generalised from Claude):

- The remote providers are `claude` and `jev`.
- Saving settings with a remote provider enabled needs `consent: true` and a signed-in account. The sorter stores `agreed: { provider, account }`.
- `sort()` refuses until both match. Agreeing to Claude for an account does not cover Jev, and the reverse holds too.
- Choosing a local provider clears `agreed`, as choosing Ollama does today.
- `forgetClaudeKey` and `forgetJevKey` replace `forgetKey`. Forgetting the key of the provider in use turns sorting off.

**Problem codes** (`problem.js`):

- Claude's `key_*` codes become `claude_key_missing`, `claude_key_invalid` and `claude_key_refused`.
- New Jev codes: `jev_key_missing`, `jev_key_invalid`, `jev_key_refused`, `jev_busy`, `jev_offline` and `jev_failed`.
- New Ollama codes: `model_not_chat` and `model_not_decision`.
- `consent_needed` names the provider ("…before it sends this account's mail to Claude" or "…to TypeSafe"). It becomes two codes, `claude_consent_needed` and `jev_consent_needed`, so that each keeps a fixed message.

**Settings dialog** (`ui/sorting.js`): four radio buttons, each showing its own part:

- **Ollama language model, on this computer:** a model field. "Your mail stays on this computer."
- **Ollama decision model, on this computer:** a model field (default `pplx-decider-flash:4b`) and the same line.
- **Claude, from Anthropic:** as today (model, key, link, disclosure).
- **Jev, from TypeSafe:** an API key field with "Saved. Type to replace it" behaviour, "Forget the saved key", a link to `https://console.typesafe.ai/keys`, and a disclosure like Claude's that names TypeSafe.

The form sends every field each time it is saved, so a key or model typed into a hidden part is kept too. The submit button reads "Agree and send mail to Claude" or "Agree and send mail to TypeSafe" when consent applies.

**End-to-end fakes:** `test/fake-models.js` answers `POST /v1/systemone` on the Ollama address and on `api.typesafe.ai`. It uses the same rule it uses for chat (a subject word decides the category), records the prompts, and can be told to return errors.

### 4. Sorting preferences

- **Storage:** `preferences` in the `sorting` section, at most 2,000 characters after trimming. Line breaks are allowed. It is a setting, not a secret, so it is still kept on a computer with no secure storage.
- **Language models:** it is added to the system prompt (`instructions`) after the built-in guidance, under a heading. The heading says these are the reader's own rules and that they take priority over the guidance above when they apply. The mail still goes in the separate user message, so the boundary between trusted and untrusted text holds.
- **Decision models:** a companion question goes in the same request, alongside `category`, and uses the user's text only in `instructions` (trusted), never in `state`:

  ```js
  byRules: {
    type: "choice",
    instructions: {
      reader_rules: preferences,
      task: "Do the reader's rules say which category this email belongs in? Choose that category, or none if no rule is about this email.",
    },
    criteria: { important: null, personal: null, notification: null, receipt: null, newsletter: null, bulk: null, none: "no rule is about this email" },
  }
  ```

  - If `byRules.choice` is a category with probability of at least 0.5, it wins. Otherwise the `category` answer stands.
  - With no preferences, the question is left out.
  - The threshold comes from the measurement above, which found applying rules at 0.96 or more and `none` at 0.97 or more.

- **Re-sorting:** changing it counts as a change of settings, so earlier categories are dropped and mail is sorted again.
- **Disclosure:** the Claude and Jev disclosures add "…and your sorting preferences".
- **Logs:** the text is never logged, nor is its length. The log-privacy tests get a case for it.
- **Dialog:** a `<textarea>` labelled "Your sorting preferences". The page's keyboard shortcuts already ignore textareas. Under it goes a short guide and the keyword list:

```text
Your sorting preferences
┌──────────────────────────────────────────────────────────┐
│ Emails from dependabot are never important.              │
│ Anything from my bank is important.                      │
└──────────────────────────────────────────────────────────┘
Write one rule per line, in plain words. Name a sender or a
kind of email, then the category it belongs in. Categories:
important · personal · notification · receipt · newsletter · bulk
The model treats these as strong hints, not guarantees, so check
a category before you clear it.
```

The final wording goes through `slop-cop --llm-deep`, as all copy does.

### Documentation

- **`AGENTS.md`:**
  - the structure diagram and table (stores, decision client, Jev)
  - the consent rule (Claude and Jev)
  - "Credentials are never written unencrypted" (now: ciphertext in `secrets.json`)
  - the Electron 46 note
  - a "surprises" entry: decision models answer only on `/v1/systemone`, and `/api/chat` returns 400
- **`README.md`:** the four engines, the default decision model and how to pull it, Jev's key, and preferences.
- **`PRIVACY.md`:** what goes to TypeSafe, from TypeSafe's legal pages (read 24 December 2026; DPA, Privacy Policy and Master Customer Agreement all dated 17 December 2026):
  - TypeSafe AI, Inc. receives the sender, subject, preview and mailing-list flag of each unread message in the agreed account, plus the user's sorting preferences, under the user's own API key.
  - It does not use them to train models without consent.
  - It states no fixed retention period, keeps data "as long as reasonably necessary", and may review content its tools flag for abuse. It may also derive logs and statistics from it.
  - For an individual key holder, TypeSafe's Privacy Policy makes TypeSafe the controller. Zero retention is offered to enterprise customers on request.
  - `api.typesafe.ai` may process requests in different regions. Services are "primarily hosted in the United States".
  - Don't claim more than this.

## Left to the builder

- Exact wording of new messages and labels, within the meaning above, after slop-cop.
- Splitting the changes into commits, one per feature or refactor, under the gate.
- Test names and layout, following the style of `test/sorting.test.js`.
- Whether `stores.js` exposes `section` and `slot` as two factories or as one object.
