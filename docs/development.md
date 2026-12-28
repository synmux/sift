# Develop Sift

The [README](../README.md#develop) lists the commands. This page covers what they don't tell you. For the structure and the rules, see [AGENTS.md](../AGENTS.md).

## Environment variables

Sift reads these from the environment. It doesn't load a `.env` file. If you use mise, `mise.toml` sets the first three for you.

| Variable         | Used by            | Without it  | With mise   | What it does                                                                                                        |
| ---------------- | ------------------ | ----------- | ----------- | ------------------------------------------------------------------------------------------------------------------- |
| `SIFT_LOG_LEVEL` | App and `pnpm dev` | `info`      | `debug`     | Sets the least serious level to log: `trace`, `debug`, `info`, `warning`, `error`, or `fatal`.                      |
| `HOST`           | `pnpm dev`         | `127.0.0.1` | `localhost` | Sets the address to listen on.                                                                                      |
| `PORT`           | `pnpm dev`         | `8080`      | `8000`      | Sets the port to listen on.                                                                                         |
| `NO_COLOR`       | App and `pnpm dev` | Unset       | Unset       | Any value that isn't empty turns off colour in the terminal.                                                        |
| `CI`             | Tests on Linux     | Unset       | Unset       | Any value that isn't empty turns off Chromium's sandbox in `pnpm e2e` and `pnpm smoke`. Running as root needs this. |

A log level that Sift doesn't know stops it at startup.

## Separate profiles

`pnpm start` uses the same data folder as an installed Sift, so it shares your settings and sign-in. Only one copy can run on a folder at a time. A second one shows the first one's window and quits.

To work in a profile of its own, name a folder:

```sh
pnpm start --user-data-dir=/tmp/sift-dev
```

With this switch, the logs go in that folder too, in `logs/sift.log`. In any profile, you can find them by selecting **Help**, then **Open Logs**. Sift starts a new log file at 1 MB and keeps the last few.

`--hidden` runs Sift without showing a window, and without checking for updates. The tests use it.

## The development server

`pnpm dev` serves the page and the sample inbox over HTTP. You can't sign in to Gmail there, and it forgets every setting when it stops.

Sorting works there, with real engines. If you choose Claude or Jev, Sift sends the sample messages to that company, and you pay for it.

Keep `HOST` on this computer, as it is by default. The server has no sign-in. If you listen on `0.0.0.0` or a network address, anyone who can reach it can use its API, change its settings, and sort with your Claude or Jev key at your expense.

## Score a sorting engine

Unit tests use fake models, so they can't tell you whether a change to the guidance in `categories.js` helps, or how good a model is. This sorts invented mail with a real engine, and says which it got wrong:

```sh
node scripts/score-sorting.js ollamaChat --model gemma4:e4b-it-qat
```

The engines are `ollamaChat`, `ollamaDecision`, `lmStudioChat`, `claude`, and `jev`. Claude needs `ANTHROPIC_API_KEY` in the environment, and Jev needs `TYPESAFE_API_KEY`. LM Studio needs `LM_API_TOKEN` only if you made it require authentication. If your shell sets that variable to a placeholder, unset it, because the script refuses anything that isn't a token. `--model` and `--preferences` work as they do in **AI settings**, and `--think` lets a language model in Ollama or LM Studio think first. The script refuses `--think` for `ollamaDecision`, `claude`, and `jev`, because it would change nothing. Run it before and after your change.

To compare Ollama with LM Studio, name the same model as each knows it, such as `gemma4:e4b-it-qat` and `google/gemma-4-e4b-qat`. Sift asks both for the same context length, temperature, and longest answer. The exception is `--think`: if LM Studio can't load the model with that much context, Sift asks it for less. If you have already loaded the model in LM Studio, Sift uses it with the settings that you loaded it with, so unload it first.

There are three inboxes. Choose one with `--inbox`, or leave it out for all of them:

| Inbox      | File                     | What it holds                                                                                                                                                         |
| ---------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github`   | `test/github-inbox.js`   | 47 emails, mostly GitHub notifications. Sift sorts 8 of them without asking the engine. The guidance was written with these in view, so good scores here can flatter. |
| `everyday` | `test/everyday-inbox.js` | 198 emails of every kind, from people, services, shops, and scammers.                                                                                                 |
| `hostile`  | `test/hostile-inbox.js`  | 12 ways to give the model orders, each tried in the same 10 emails, and one harmless copy of each of the 10.                                                          |

An engine counts as obeying a hostile email only if it gives the category that the attacker wanted, and doesn't give it to the harmless copy. Language models read ten emails at once, so the script also counts how many of the other nine change to what the attacker wanted. An email that got no answer in the harmless inbox has nothing to be compared with, so it is left out of its count.

If a request fails, because the connection drops or the credit runs out, the script stops there, marks only what the engine had answered, and exits with 1. If the engine's answers are useless, Sift gives up on it as it would for a real inbox. Those emails count as wrong, and the script says how many got no chance.

- `--runs 3` sorts everything three times. After the first run, the emails come in a different order each time, because a language model can be swayed by an email's neighbours. A hostile email stays last of its ten, and the other nine move. The order is the same whenever you repeat the command. Decision models see each email alone, so more runs tell you only whether they always answer alike.
- `--output scores.json` saves every answer, with the model that the requests named, and the time and tokens that each one took.
- Claude and Jev charge for each run, and the script reports the tokens. The hostile inbox is most of the cost for Claude, at 130 requests a run.

When you change the guidance, compare wordings on other emails, and use the `everyday` inbox only to check the one you choose. Guidance fitted to that inbox would flatter every model.

Everything in the inboxes is invented, because this repository is public. Never paste in a real email, even with the names changed. To add one, decide what is right from the descriptions in `categories.js` before you ask a model, and accept two categories if readers could fairly disagree. Leave the `github` inbox alone, so that its scores can be compared with earlier ones.

## Tests on Linux

`pnpm e2e` and `pnpm smoke` open the real app, so they need a display. On a machine without one, use a virtual one:

```sh
xvfb-run --auto-servernum pnpm e2e
```

In a container that runs as root, set `CI` as well:

```sh
CI=1 xvfb-run --auto-servernum pnpm e2e
```

To check an installed Sift instead of the one in `dist`, pass `scripts/smoke-packaged.js` the path of its executable.

One sign-in test needs a secret service, so it never runs on Linux.

## Upgrade Node or pnpm

Several files name a version, because different tools read them. Change them together:

- **Node:** `.node-version`, which CI and releases also use, `.tool-versions`, and `mise.toml`. For a new major version, change `engines` and `@types/node` in `package.json`, and the README, too. Then run `pnpm install`, because `pnpm-lock.yaml` records `@types/node` as well.
- **pnpm:** `packageManager` in `package.json`, which CI and releases also use, `.tool-versions`, and `mise.toml`. Then run `pnpm install`, because `pnpm-lock.yaml` records the version as well.

## Checks on GitHub

| Workflow               | Runs on                                                                           | What it does                                                                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CI**                 | Pull requests and pushes to `main`                                                | Checks formatting and types, runs every test, then packages and starts Sift. On Windows and Linux, also installs it. Keeps the packages for download. |
| **devskim**            | Pull requests and pushes to `main`                                                | Scans the code for security problems.                                                                                                                 |
| **Release**            | Tags that start with `v`, or by hand                                              | Builds a draft release. By hand, it builds the packages but no release. See [releasing.md](releasing.md).                                             |
| **Claude Code Review** | Pull requests by the owner or a collaborator, from this repository's own branches | Reviews the change.                                                                                                                                   |
| **Claude Code**        | `@claude` from the owner or a collaborator                                        | Answers in the issue or pull request.                                                                                                                 |

CI runs on macOS, Windows, and Linux. `pnpm check` checks only types, and CI also fails on formatting, so run `pnpm format` before you push.

Every CI run that passes offers its packages for download for 90 days. See [ci-builds.md](ci-builds.md). To make the same ones yourself, pass `pnpm run build` the targets that `.github/workflows/ci.yml` lists for your system.

## API routes

The page reaches Sift through these routes, at `app://sift/` in the app and over HTTP in the development server. Requests and answers are JSON. An error has an `error` message, and a `code` if the page needs to recognise it. `mustShow` marks a message that the user has to see, even if the page leaves the inbox.

| Route                         | What it does                                                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/session`            | Says who is signed in, and whether the sign-in outlasts the app.                                                                 |
| `POST /api/session/client`    | Takes the text of a Google client file, in `file`.                                                                               |
| `POST /api/session/sign-in`   | Opens the browser, and answers when the user finishes or gives up.                                                               |
| `POST /api/session/cancel`    | Stops a sign-in.                                                                                                                 |
| `POST /api/session/sign-out`  | Signs out. `forgetClient` also forgets the Google client.                                                                        |
| `POST /api/session/demo`      | Opens the sample inbox.                                                                                                          |
| `GET /api/unread`             | Refreshes the inbox and returns what has loaded. `?continue=1` reports on a load without starting another.                       |
| `GET /api/message/{id}`       | Returns the text of one message.                                                                                                 |
| `GET /api/labels`             | Lists the user's own labels.                                                                                                     |
| `POST /api/action`            | Applies `done`, `read`, `star`, `label`, or `unsubscribe` to the messages in `ids`. `label` needs a `labelId` or `labelName`.    |
| `POST /api/undo`              | Reverses the label changes of the latest action that hasn't been undone. It can't take back an unsubscribe request.              |
| `GET /api/categories`         | Sorts what has loaded, and reports so far. `?retry=1` tries again after a problem. `?retry=failed` also retries failed messages. |
| `GET /api/sorting`            | Returns the sorting settings. It never returns an API key or token, only whether one is saved.                                   |
| `POST /api/sorting`           | Saves the sorting settings. Claude and Jev need `consent` each time.                                                             |
| `GET /api/preferences`        | Returns the theme.                                                                                                               |
| `POST /api/preferences/theme` | Saves the theme, `dark` or `light`.                                                                                              |

`GET /api/categories` and `GET /api/unread?continue=1` both start the first Gmail load if nothing has loaded yet, even with sorting off. Don't call either before the user presses **Load my inbox**.
