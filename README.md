# Sift

Sift is a desktop app for clearing a busy Gmail inbox from the keyboard. It groups your unread messages by sender, so you can archive, label, or unsubscribe from a whole sender with one key.

Sift runs on macOS, Windows, and Linux. It talks to Gmail from your computer, with no server in between.

## Install

There is no release to download yet. Until there is, [download a build from CI](docs/ci-builds.md) or [run Sift from its source](#develop).

Releases will appear on the [releases page](https://github.com/synmux/sift/releases), with a file for each system:

| System  | File                     | Notes                                                                                                                                                                                                 |
| ------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS   | `.dmg`, `arm64` or `x64` | Choose `arm64` for Apple silicon and `x64` for Intel.                                                                                                                                                 |
| Windows | `windows-setup.exe`      | The installer isn't signed. If SmartScreen stops it, select **More info**, then **Run anyway**.                                                                                                       |
| Linux   | `.AppImage` or `.deb`    | On Ubuntu 24.04 or later, choose the `.deb`, because an AppImage runs there without Chromium's sandbox. To stay signed in after you quit, you need a password store such as GNOME Keyring or KWallet. |

An installed Sift checks GitHub for a new release when it starts and once a day after that. On macOS, it downloads a new release in the background, tells you when it is ready, and installs it when you quit.

On Windows and Linux, it only tells you. Nothing there can check that an update comes from Sift's makers, so Sift leaves the choice to you. To download the new version, select **Help**, then **Latest Release**. Install it over the old one.

To look around before you connect anything, select **Try a sample inbox**.

## Connect your Gmail account

Sift signs in with a Google client that belongs to you. A client is the identity an app shows Google when it asks for access. Google calls this setup Personal mode. It needs no review by Google, and it works only for the account that created it.

1. Open [Google's Personal mode page](https://console.cloud.google.com/auth/overview/personal) with the Gmail account you want to use, and follow the setup.
2. Create a client with the type **Desktop app**, then download its JSON file. Google shows the client's secret only once.
3. Drop the file onto Sift's window.
4. Select **Open the Gmail API page** in Sift, then select **Enable** on Google's page.
5. Select **Sign in with Google** and approve access in your browser.

Sift stays signed in until you sign out. To sign out, select your address at the top of the window. Signing out also ends Sift's access at Google, which can sign Sift out on your other computers too.

## Use Sift

When Sift starts, it waits for you to select **Load my inbox** before it loads any mail. To set up sorting first, select **AI settings**.

An action applies to the senders you selected. With no selection, it applies to the message in focus, or to every message from the current sender.

The filter chooses which senders you see, not which of their messages. If one subject matches, the sender's other messages are still there, and an action on the sender covers them all. Senders you selected stay selected when the filter hides them, so check the line beside the **Open in Gmail** button, which says what an action will reach.

| Key                  | Action                                   |
| -------------------- | ---------------------------------------- |
| `j` / `k`, `↓` / `↑` | Move through senders or messages         |
| `Enter`, `o`         | Open the sender, then preview a message  |
| `Esc`                | Go back to the sender                    |
| `e`                  | Mark as read and archive                 |
| `m`                  | Mark as read                             |
| `s`                  | Star                                     |
| `l`                  | Choose or create a label                 |
| `u`                  | Unsubscribe and archive                  |
| `x`                  | Select a sender                          |
| `z`                  | Undo                                     |
| `r`                  | Refresh                                  |
| `/`                  | Filter senders and subjects              |
| `c` / `C`            | Show the next or previous category       |
| `,`, `⌘,` / `Ctrl+,` | Open AI settings                         |
| `g`                  | Open the message in Gmail                |
| `t`                  | Switch between the light and dark themes |
| `?`                  | Show these shortcuts                     |

- **Undo** covers your last 20 actions, until you quit or sign out. It can't reverse an unsubscribe.
- **Unsubscribe** asks you to confirm first. It uses the sender's one-click address or email address if there is one. Otherwise, it opens the sender's page in your browser. It refuses a one-click address that leads to a private network.
- **Large inboxes** load up to 1,000 of your newest unread messages. Google limits how fast an app can read, so Sift loads about 200 a minute after the first 200. You can work while it loads. The row below the header shows how far loading and sorting have got, with a tick when each finishes. If the model gives some messages no category, a **Retry** button beside the sorting bar counts them. Select it to ask about them again.

## Sort mail into categories

Sift can ask a model to sort your unread mail into categories. Sorting is off until you choose an engine. Choose a category above the list of senders to see only that mail. Actions then apply only to the messages shown. The model can't change your mail, but it can put a message in the wrong category, so look before you clear one.

| Keyword        | What belongs in it                                                                       |
| -------------- | ---------------------------------------------------------------------------------------- |
| `important`    | Mail you must act on, answer, or know about soon, such as deadlines or security warnings |
| `personal`     | Mail a person wrote to you, with nothing urgent in it                                    |
| `notification` | Automatic updates from a service, such as alerts, reminders, and sign-in codes           |
| `receipt`      | Orders, invoices, payments, bookings, and deliveries                                     |
| `newsletter`   | Articles, digests, and other reading you subscribed to                                   |
| `bulk`         | Marketing, promotions, surveys, scams, and other unwanted mail                           |

No model spots every scam, and some still land in `important`. Being there doesn't make a message genuine.

Select **AI settings** or press `,` to choose an engine, or **Off** to turn sorting off. There are five engines:

| Engine                   | Where it runs    | What you need                                        |
| ------------------------ | ---------------- | ---------------------------------------------------- |
| Ollama language model    | On your computer | [Ollama](https://ollama.com) 0.30.6 or later         |
| Ollama decision model    | On your computer | A recent version of Ollama                           |
| LM Studio language model | On your computer | A recent version of [LM Studio](https://lmstudio.ai) |
| Claude                   | Anthropic        | An Anthropic API key                                 |
| Jev                      | TypeSafe         | A TypeSafe API key                                   |

A language model reads a batch of emails and writes back a category for each. A decision model is built to choose from a fixed list, and Sift asks it about one email at a time.

### GitHub notifications

GitHub puts a person's name on its notifications, even the ones about what you did yourself, so they can look like personal mail. Sift reads what GitHub says about each one, and sorts them like this:

- **Your own activity**, such as your comments and pushes, is always `notification`. Sift needs no model to see that, so it costs nothing and sends nothing. Reports on workflow runs go to the model, even for runs that you started, because the news is how they went.
- **Everything else** goes to the model, with the reason GitHub gives for sending it, whether a person or a bot caused it, and whether the project is in your own account. Sift tells the model that it is `important` only if a person asks you for something, a person reports a bug in your own project, or it is about security or billing. A project in an organisation doesn't count as your own.

Sorting preferences override both. If you have any, the model sorts your own activity too, because your rules might be about it.

### Ollama

The default language model is `gemma4:e4b-it-qat`, at about 6 GB:

```sh
ollama pull gemma4:e4b-it-qat
```

The default decision model is `pplx-decider-flash:4b`, at about 6 GB:

```sh
ollama pull pplx-decider-flash:4b
```

For either engine, you can type the name of another model that you have downloaded. Sift refuses models that run in Ollama's cloud.

### LM Studio

The default model is `google/gemma-4-e4b-qat`, the same one as Ollama's, at about 6 GB. Download it in LM Studio, or from a terminal:

```sh
lms get google/gemma-4-e4b-qat
```

Keep LM Studio open while Sift sorts. You don't need to turn on its server or load the model first. To use another language model that you have downloaded, type its name as `lms ls` lists it.

Sift uses only models on this computer. If LM Link connects LM Studio to your other devices, Sift never uses the models on those. It doesn't use LM Studio Bionic either, which is a separate app whose models can be in the cloud.

LM Studio doesn't ask for an API token unless you turn on **Require Authentication** in its **Server Settings**. If you do, create a token there with **Manage Tokens**. Then, in Sift's **AI settings**, tick **LM Studio asks for an API token** and paste it. Clear the box to make Sift forget the token.

### Thinking

Some language models can reason before they answer. In our tests, that put a few more emails in the right category, but took 5 to 20 times as long. Sift therefore stops models in Ollama and LM Studio from doing it. To allow it, tick **Let the model think first** in **AI settings**. The box covers both apps, and changing it sorts your mail again.

A model needs more room to think, so Sift asks LM Studio to give it a context of 16,384 tokens instead of 8,192, or as many as the model can have if that is fewer. If LM Studio can't load the model with that many, perhaps for lack of memory, Sift asks for 8,192 after all. If you loaded the model in LM Studio yourself, Sift uses it as it is. A long thought can fill a smaller context, and Sift then asks about those emails again, one at a time. To avoid the extra work, unload the model in LM Studio before you tick the box. Sift then loads it with enough context.

Sift can't stop every model. gpt-oss, for one, thinks as little as Ollama or LM Studio can make it.

### Claude and Jev

These two send part of each unread message to another company, so Sift asks you to agree first. Your agreement covers one engine and one Gmail account, and Sift asks again whenever you save the settings, or when a new version would send more.

- **Claude** lets you choose Haiku, Sonnet, or Opus, and starts with Haiku. It needs an [Anthropic API key](https://platform.claude.com/settings/keys), and Anthropic charges you for each use. Anthropic doesn't let apps like Sift use a Claude subscription directly. Some subscriptions include monthly API credit, which works with a key.
- **Jev** needs a [TypeSafe API key](https://console.typesafe.ai/keys), and TypeSafe charges you for each use. In December 2026 it listed Jev at $0.042 for each million input tokens, with output free. Check [TypeSafe's prices](https://typesafe.ai/pricing) before you rely on that. Sift always uses the model `jev-1.16.0`.

### Sorting preferences

You can tell the sorter about your own mail in **Your sorting preferences**, in up to 2,000 characters. Write one rule per line, in plain words. Name a sender or a kind of email, then one of the keywords above:

```text
Emails from dependabot are never important.
Anything from my bank is important.
```

Every engine gets your rules. A model can still get one wrong, so check a category before you clear it. Saving a change to them sorts your mail again, which Claude and Jev charge for.

## Privacy

Your mail goes between Google and your computer. If you choose to sort it with Claude or Jev, Sift also sends the sender, subject, and preview of each unread message to Anthropic or TypeSafe, with a few details about GitHub notifications. Your sorting preferences go too. Sift keeps your mail in memory and discards it when you quit. For details, see [PRIVACY.md](PRIVACY.md).

## Where Sift keeps its files

Sift keeps your settings, sign-in, API keys, and any LM Studio token in its data folder:

| System  | Folder                               |
| ------- | ------------------------------------ |
| macOS   | `~/Library/Application Support/Sift` |
| Windows | `%APPDATA%\Sift`                     |
| Linux   | `~/.config/Sift`                     |

- `preferences.json` holds your theme and sorting settings. A mistake in a hand edit turns sorting off. To fix it, select **AI settings**, choose an engine, check the rest, and save.
- `secrets.json` holds your sign-in, API keys, and LM Studio token, encrypted for your account on this computer. Sift can't read a copy of it on another computer, so sign in and enter your keys again there.
- To find the logs, select **Help**, then **Open Logs**.

Builds from before 24 December 2026 used files called `credentials`, `claude-key`, and `sorting.json`. Sift no longer reads them, so you can delete them.

## Solve problems

| Message or symptom                                                                         | What to do                                                                                                                                    |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| "That client is for a web application"                                                     | Create another client with the type **Desktop app**.                                                                                          |
| "The Gmail API is off"                                                                     | Select the button in the message, enable the API, wait a minute, then sign in again.                                                          |
| "Google no longer accepts this client"                                                     | Google deletes clients that go unused for six months. Create a new one and add its file.                                                      |
| Google says an administrator blocked Sift                                                  | Your organisation restricts which apps can read mail. Ask an administrator to allow your client.                                              |
| Sift asks you to sign in at every start                                                    | Your system has no password store, so Sift keeps your sign-in and API keys in memory. On Linux, install GNOME Keyring or KWallet.             |
| "Ollama doesn't have this model"                                                           | Download the model with `ollama pull`, or choose one that you have, then refresh. If you have it and use a decision model, update Ollama.     |
| "That Ollama model only makes decisions"                                                   | Select **Ollama decision model** for it, or name a language model.                                                                            |
| "That Ollama model can't make decisions"                                                   | Name a decision model, such as `pplx-decider-flash:4b`, or select **Ollama language model**.                                                  |
| "Add a Claude API key first" or "Add a Jev API key first"                                  | Select **AI settings**, paste your key, and save.                                                                                             |
| "That doesn't look like a Claude API key" or "a Jev API key"                               | Copy the whole key again, with no spaces inside it.                                                                                           |
| "Claude refused this API key" or "TypeSafe refused this API key"                           | Check the key on the company's site, or create another.                                                                                       |
| "Sift needs your agreement before it sends this account's mail to Claude" or "to TypeSafe" | Select **AI settings**, read what Sift will send, then select **Agree and send mail**. Or choose an engine that runs on your computer.        |
| "TypeSafe is busy, or you've reached its limit"                                            | Wait, then refresh.                                                                                                                           |
| "Couldn't reach TypeSafe"                                                                  | Check your connection, then refresh.                                                                                                          |
| "Jev couldn't sort your mail"                                                              | Refresh to try again. If it keeps happening, choose another engine.                                                                           |
| "Ollama isn't running"                                                                     | Start or install Ollama, then refresh.                                                                                                        |
| "That Ollama model runs in the cloud"                                                      | Choose a model that runs on your computer.                                                                                                    |
| "LM Studio isn't open"                                                                     | Open, install or update LM Studio, then refresh.                                                                                              |
| "LM Studio doesn't have this model"                                                        | Download the model with `lms get`, or type the name of one that `lms ls` lists, then refresh.                                                 |
| "That LM Studio model is on another of your devices"                                       | Download the model on this computer, or choose one that is here.                                                                              |
| "That LM Studio model can't sort mail"                                                     | Name a language model. Sift can't use LM Studio's embedding or decision models.                                                               |
| "LM Studio wants an API token"                                                             | Create a token in LM Studio, then add it in **AI settings**. See [LM Studio](#lm-studio).                                                     |
| "That doesn't look like an LM Studio API token"                                            | Copy the whole token again. It begins with `sk-lm-` and has a colon in the middle. LM Studio shows it only once, so you may need a new one.   |
| "LM Studio refused this API token"                                                         | Check that LM Studio still lists the token under **Manage Tokens**, or create another.                                                        |
| "Your Claude account has no API credit"                                                    | Add credit on Anthropic's site, then refresh.                                                                                                 |
| "The model's answers made no sense"                                                        | Choose a different model.                                                                                                                     |
| "Google signed you in without access to Gmail"                                             | Sign in again, and leave Gmail access ticked on Google's page.                                                                                |
| "Your saved sign-in can't be read on this computer"                                        | Sign in again to replace it.                                                                                                                  |
| "You're signed out here, but Google couldn't be told"                                      | Remove Sift from your [Google account permissions](https://myaccount.google.com/permissions).                                                 |
| "This sender has no unsubscribe link"                                                      | Archive the mail with `e`, or open it in Gmail with `g` and unsubscribe there.                                                                |
| "Retry 3 failed" beside the sorting bar                                                    | The model gave three messages no category. Select the button to ask again, which Claude and Jev charge for, or choose another engine.         |
| Anything else                                                                              | Select **Help**, then **Open Logs**, and [report the problem](https://github.com/synmux/sift/issues). The logs leave out what your mail says. |

## Develop

You need Node 26 and pnpm. If you use [mise](https://mise.jdx.dev), run `mise install` to get both.

```sh
pnpm install
pnpm start
```

| Command         | What it does                                                            |
| --------------- | ----------------------------------------------------------------------- |
| `pnpm start`    | Runs the app.                                                           |
| `pnpm dev`      | Serves the page with the sample inbox at the `HOST` and `PORT` you set. |
| `pnpm check`    | Checks types.                                                           |
| `pnpm format`   | Formats every file.                                                     |
| `pnpm test`     | Runs the unit tests.                                                    |
| `pnpm e2e`      | Drives the app, out of sight, against a fake Google.                    |
| `pnpm run pack` | Packages an unsigned app for your computer in `dist`.                   |
| `pnpm smoke`    | Starts the packaged app and checks that it loads.                       |

On macOS, `pnpm start` runs a copy of Electron that has Sift's name and icon. It makes one in `node_modules/.cache/sift` when you first run it, and another after an Electron update. You can delete old copies whenever Sift isn't running.

`SIFT_LOG_LEVEL` sets how much Sift logs: `trace`, `debug`, `info`, `warning`, `error`, or `fatal`.

The design is in [AGENTS.md](AGENTS.md), and the release steps are in [docs/releasing.md](docs/releasing.md).

## Licence

[MIT](LICENSE)
