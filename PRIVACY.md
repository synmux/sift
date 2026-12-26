# Privacy policy

Last updated: 25 December 2026

Sift is a desktop app that shows you your unread Gmail messages and changes them when you ask. It runs on your computer. The people who make Sift operate no server for it, and they receive none of your data.

## What Sift reads

When you sign in, you give Sift permission to read, label, archive, and send mail in one Gmail account. Google calls this permission `gmail.modify`. It doesn't let Sift delete your mail for good.

Sift uses that permission for these purposes:

- To list your unread inbox messages, with their senders, subjects, dates, labels, previews, and unsubscribe addresses. For GitHub notifications, Sift also reads why GitHub sent each one, and the GitHub account names of you and of whoever caused it.
- To show the text of a message when you open it.
- To archive, star, label, or mark messages as read when you say so.
- To sort your unread messages into categories, if you turn that on.
- To send an unsubscribe email when you ask for one and the sender accepts email requests.

## Where your data goes

| Destination                   | What Sift sends                                                                                                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google                        | Requests to read and change your mail, and your sign-in.                                                                                                                     |
| A sender you unsubscribe from | The unsubscribe request that the sender's own message asks for. It can identify you to them.                                                                                 |
| Anthropic                     | The sender, subject, preview, and mailing-list flag of each unread message, the GitHub details described below, and your sorting preferences, if you choose Claude.          |
| TypeSafe AI, Inc.             | The same details and preferences, if you choose Jev.                                                                                                                         |
| GitHub                        | From an installed Sift, a request for the latest version at each start and then once a day. On macOS, also the download if there is one. It contains nothing from your mail. |

## How Sift sorts your mail

Once you choose an engine, Sift gives its model the sender, subject, and preview of each unread message, and whether it came from a mailing list. The model answers with a category. Sift never gives it the full text. If you write sorting preferences, Sift sends them to the engine you choose, along with those details.

For a GitHub notification, Sift also gives the model the reason GitHub gives for sending it, such as `review_requested`. It adds whether you, another person, or a bot caused it, and whether the project is in your own account. It doesn't pass on the account names in the headers that it reads this from. If you have no sorting preferences, Sift sorts notifications of your own GitHub activity by itself, and gives those to no model. Reports on workflow runs aren't among them, even for runs that you started, so those do go to the model.

- **Ollama, if you choose it.** A language model or a decision model runs on your computer, and your mail and preferences stay there. Sift refuses Ollama models that run in the cloud. Without Ollama, this choice sorts nothing.
- **LM Studio, if you choose it.** A language model runs on your computer, and your mail and preferences stay there. If you use LM Link, LM Studio can also reach models on your other devices. Sift refuses those, and never uses LM Studio Bionic, a separate app whose models can be in the cloud. Without LM Studio, this choice sorts nothing.
- **Claude, if you choose it.** Sift sends the details to Anthropic with your own API key. [Anthropic's commercial terms](https://www.anthropic.com/legal/commercial-terms) and [privacy policy](https://www.anthropic.com/legal/privacy) cover what Anthropic does with them.
- **Jev, if you choose it.** TypeSafe AI, Inc. receives the sender, subject, preview, and mailing-list flag of each unread message in the account you agreed to, the GitHub details above, and your sorting preferences, under your own API key. TypeSafe doesn't use them to train models without consent. It states no fixed retention period and keeps data "as long as reasonably necessary". It may review content that its tools flag for abuse. It may also derive logs and statistics from your content. If you hold the key as an individual, TypeSafe's privacy policy makes TypeSafe the controller of that data. It offers zero retention to enterprise customers on request. `api.typesafe.ai` may process requests in different regions, and TypeSafe's services are "primarily hosted in the United States". See [TypeSafe's privacy policy](https://typesafe.ai/legal/privacy-policy) and [data processing addendum](https://typesafe.ai/legal/data-processing).

Before Sift sends mail to Claude or Jev, it asks for your agreement. You agree separately for each of them and for each Gmail account. If a new version of Sift would send them more, it asks you again.

To change the engine or model, select **AI settings** at the top of the window. To turn sorting off, choose **Off** there.

Sift contains no analytics, advertising, or tracking. It doesn't load images or other content from your messages.

## What Sift keeps

- **Your sign-in.** Sift saves your address, the Google client you created for it, and the token that keeps you signed in. It encrypts them with your system's secret storage. If your system has none, Sift keeps them in memory until you quit.
- **Your API keys** for Claude and Jev, and your API token for LM Studio, if you add them. Sift sends the token only to LM Studio on your computer. Sift also keeps a record of the engine you agreed to. That record includes the address of the account whose mail the engine gets. Sift encrypts the keys, the token, and the record in `secrets.json`, in the same way as your sign-in.
- **Your sorting settings.** Sift remembers whether to sort, which engine and models to use, and your sorting preferences. It doesn't encrypt these, so don't put secrets in your preferences.
- **Your mail.** Sift holds messages and their categories in memory, and discards them when you quit.
- **Logs.** Sift keeps a few megabytes of logs on your computer. They record what Sift did, message and label identifiers from Google, and the domains of senders you unsubscribe from. They leave out addresses, subjects, message text, label names, categories, your sorting preferences, and anything secret. Nothing sends them anywhere.
- **Your theme.** Sift remembers whether you chose light or dark.
- **An update ID.** The library that updates Sift writes a random ID to Sift's data folder. Sift never sends it.

Sift keeps your settings and theme in `preferences.json`, and the encrypted sign-in, keys, and LM Studio token in `secrets.json`. Both files are in Sift's data folder on your computer.

## How to remove your data

Select your address at the top of the window, then select **Sign out**. Sift asks Google to end its access and deletes your sign-in from your computer. To remove your Google client too, select **Sign out and forget the Google client**. Signing out keeps your API keys, LM Studio token, sorting settings, and theme. It also keeps the record of the engine you agreed to, which names your Gmail address. To remove that record, select **AI settings**, choose **Off** or an engine that runs on your computer, and save. To remove a key, select **AI settings**, choose Claude or Jev, tick **Forget the saved key**, and save. To remove the LM Studio token, choose LM Studio there, clear **LM Studio asks for an API token**, and save. To remove your preferences, empty the box and save.

Signing out doesn't touch the `credentials`, `claude-key`, or `sorting.json` files that an earlier build may have left in Sift's data folder. Delete them yourself.

You can also end Sift's access from your [Google account permissions](https://myaccount.google.com/permissions).

## Google's rules

Sift's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## Questions and changes

To ask a question, [open an issue on GitHub](https://github.com/synmux/sift/issues). Changes to this policy appear in this file, and its history shows each one.
