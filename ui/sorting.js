// Mail categories: their names, the filter bar, and the settings dialog.
import { api } from "./api.js";
import { $, $$, esc, redraw, setText } from "./dom.js";

/** Every category by its name in the API, most pressing first. */
export const categoryNames = {
  important: "Important",
  personal: "Personal",
  notification: "Notification",
  receipt: "Receipt",
  newsletter: "Newsletter",
  bulk: "Bulk",
};

/**
 * The groups as one category shows them: only its messages, and only senders
 * who have some. Actions use the same view, so they never reach hidden mail.
 *
 * @template {{ messages: { id: string }[] }} Group
 * @param {Group[]} groups
 * @param {Record<string, string>} categories By message id.
 * @param {string | null} chosen Null for all mail.
 * @returns {Group[]}
 */
export const inCategory = (groups, categories, chosen) =>
  chosen === null
    ? groups
    : groups.flatMap((group) => {
        const messages = group.messages.filter(
          ({ id }) => categories[id] === chosen,
        );
        return messages.length ? [{ ...group, messages }] : [];
      });

/**
 * The most pressing category among some messages, if any has one.
 *
 * @param {{ id: string }[]} messages
 * @param {Record<string, string>} categories
 */
export const mostPressing = (messages, categories) =>
  Object.keys(categoryNames).find((name) =>
    messages.some(({ id }) => categories[id] === name),
  );

/**
 * The view before or after this one, going round from the last to all mail.
 *
 * @param {string | null} chosen
 * @param {1 | -1} step
 */
export function nextCategory(chosen, step) {
  const views = [null, ...Object.keys(categoryNames)];
  return (
    views.at((views.indexOf(chosen) + step + views.length) % views.length) ??
    null
  );
}

/** @param {string | undefined} category */
export const categoryBadge = (category) =>
  category
    ? `<span class="category" data-category="${esc(category)}">${categoryNames[category]}</span>`
    : "";

/**
 * Draw the filter bar.
 *
 * @param {object} view
 * @param {import("../src/sorting/sorter.js").SortingState | null} view.sorting
 * @param {{ messages: { id: string }[] }[]} view.groups All mail.
 * @param {string | null} view.chosen
 * @param {(category: string | null) => void} view.choose
 */
export function renderCategories({ sorting, groups, chosen, choose }) {
  const bar = $("#categories");
  bar.hidden = !sorting?.enabled;
  $("#sortingStatus").hidden = !sorting?.enabled;
  if (!sorting?.enabled) return;
  const messages = groups.flatMap((group) => group.messages);
  const button = (category, name, count) =>
    `<button data-key="${category ?? "all"}" data-choose="${category ?? ""}" aria-pressed="${category === chosen}">${name} <span>${count}</span></button>`;
  redraw(
    bar,
    button(null, "All", messages.length) +
      Object.entries(categoryNames)
        .map(([category, name]) =>
          button(
            category,
            name,
            messages.filter(({ id }) => sorting.categories[id] === category)
              .length,
          ),
        )
        .join(""),
  );
  $$("[data-choose]").forEach(
    (each) => (each.onclick = () => choose(each.dataset.choose || null)),
  );
  $("#sortingStatus").dataset.tone = sorting.problem ? "warning" : "";
  setText($("#sortingStatus"), sorting.problem?.message ?? "");
}

/**
 * The providers that send mail to another company: who gets it, which engine
 * sorts it, whom the button names, and the fields for the key.
 */
const remoteEngines = {
  claude: {
    company: "Anthropic",
    engine: "Claude",
    recipient: "Claude",
    keyField: "claudeKey",
    forgetField: "forgetClaudeKey",
  },
  jev: {
    company: "TypeSafe",
    engine: "Jev",
    recipient: "TypeSafe",
    keyField: "jevKey",
    forgetField: "forgetJevKey",
  },
};

/**
 * Fill the dialog with the sorting settings.
 *
 * @param {object} handlers
 * @param {() => void} handlers.close Close the dialog.
 * @param {() => void} handlers.saved
 * @param {(error: Error) => void} handlers.failed Report a failure to save
 *   after the user has closed the dialog.
 */
export async function showSortingSettings({ close, saved, failed }) {
  const settings = await api("/api/sorting");
  // Another key may have opened a dialog in the meantime. Leave it alone, as
  // Enter still belongs to it.
  if ($("#dialog").open) return;
  // Only fixed text goes in as HTML. The settings are filled in below as
  // values, so nothing in them can be read as markup.
  //
  // The disclosure is what the user agrees to send. When it grows, raise
  // `disclosure` in `src/sorting/sorter.js`, so that Sift asks everyone again.
  $("#dialogContent").innerHTML = `<h2>Sort mail into categories</h2>
  <form id="sortingForm">
    <fieldset><legend>Sort with</legend>
      <label class="choice"><input type="radio" name="provider" value="off"> Off</label>
      <label class="choice"><input type="radio" name="provider" value="ollamaChat"> Ollama language model, on this computer</label>
      <label class="choice"><input type="radio" name="provider" value="ollamaDecision"> Ollama decision model, on this computer</label>
      <label class="choice"><input type="radio" name="provider" value="lmStudioChat"> LM Studio language model, on this computer</label>
      <label class="choice"><input type="radio" name="provider" value="claude"> Claude, from Anthropic</label>
      <label class="choice"><input type="radio" name="provider" value="jev"> Jev, from TypeSafe</label>
    </fieldset>
    <label for="preferences">Your sorting preferences</label>
    <textarea id="preferences" name="preferences" maxlength="2000" rows="4" aria-describedby="preferencesGuide"></textarea>
    <div id="preferencesGuide">
      <p>Write one rule per line, in plain words. Name a sender or a kind of email, then the category it belongs in. The categories are <span id="categoryKeywords"></span>.</p>
      <p>The model treats your rules as strong hints, not guarantees, so check a category before you clear it.</p>
    </div>
    <div data-provider="ollamaChat">
      <label>Ollama model <input name="ollamaChatModel" spellcheck="false" autocomplete="off"></label>
      <p>Your mail stays on this computer.</p>
    </div>
    <div data-provider="ollamaDecision">
      <label>Decision model <input name="ollamaDecisionModel" spellcheck="false" autocomplete="off"></label>
      <p>Your mail stays on this computer.</p>
    </div>
    <div data-provider="lmStudioChat">
      <label>LM Studio model <input name="lmStudioChatModel" spellcheck="false" autocomplete="off"></label>
      <label class="choice"><input type="checkbox" name="usesLmStudioToken"> LM Studio asks for an API token</label>
      <div id="lmStudioTokenFields">
        <label>LM Studio API token <input name="lmStudioToken" type="password" placeholder="sk-lm-…" autocomplete="off"></label>
        <p>Create one in LM Studio: open the Developer page, then Server Settings, then Manage Tokens. Sift forgets it if you clear the box.</p>
      </div>
      <p>Your mail stays on this computer.</p>
    </div>
    <div data-provider="ollamaChat lmStudioChat">
      <label class="choice"><input type="checkbox" name="thinking"> Let the model think first</label>
      <p>Some models can reason before they answer. That puts a few more emails in the right category, but takes many times as long.</p>
    </div>
    <div data-provider="claude">
      <fieldset><legend>Claude model</legend>
        <label class="choice"><input type="radio" name="claudeModel" value="haiku"> Haiku</label>
        <label class="choice"><input type="radio" name="claudeModel" value="sonnet"> Sonnet</label>
        <label class="choice"><input type="radio" name="claudeModel" value="opus"> Opus</label>
      </fieldset>
      <label>API key <input name="claudeKey" type="password" placeholder="sk-ant-…" autocomplete="off"></label>
      <label class="choice"><input type="checkbox" name="forgetClaudeKey"> Forget the saved key, and stop using Claude</label>
      <p><a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener">Create a key ↗</a> Claude charges your API account for each use. Subscriptions can’t be used here, but some include API credit.</p>
    </div>
    <div data-provider="jev">
      <label>Jev API key <input name="jevKey" type="password" autocomplete="off"></label>
      <label class="choice"><input type="checkbox" name="forgetJevKey"> Forget the saved key, and stop using Jev</label>
      <p><a href="https://console.typesafe.ai/keys" target="_blank" rel="noopener">Create a key ↗</a> TypeSafe charges your API account for each use.</p>
    </div>
    <p id="keptUntilQuit">This computer has nowhere secure to keep an API key or token, so Sift forgets it when you quit.</p>
    <p id="disclosure"><strong>Sift will send <span data-company></span> the sender, subject and preview of each unread message in this account</strong>, so that <span data-engine></span> can choose its category. It also says whether the message came from a mailing list. For a GitHub notification, it adds the reason GitHub gives for sending it, whether you, another person or a bot caused it, and whether the project is your own. It sends your sorting preferences too, and nothing else from your mail.</p>
    <p id="sortingError" role="alert" hidden></p>
    <button class="primary" id="saveSorting"></button>
  </form>`;
  const form = $("#sortingForm");
  const fields = form.elements;
  fields.provider.value = settings.enabled ? settings.provider : "off";
  for (const name of [
    "preferences",
    "ollamaChatModel",
    "ollamaDecisionModel",
    "lmStudioChatModel",
    "claudeModel",
  ])
    fields[name].value = settings[name];
  $("#categoryKeywords").append(
    ...Object.keys(categoryNames).flatMap((category, position) => {
      const keyword = document.createElement("code");
      keyword.textContent = category;
      return position ? [", ", keyword] : [keyword];
    }),
  );
  /**
   * Say that a key is saved, or take away the box that would forget it.
   *
   * @param {keyof typeof remoteEngines} provider
   * @param {boolean} isSaved
   */
  const showKey = (provider, isSaved) => {
    const { keyField, forgetField } = remoteEngines[provider];
    if (isSaved) fields[keyField].placeholder = "Saved. Type to replace it";
    else fields[forgetField].closest("label").remove();
  };
  showKey("claude", settings.hasClaudeKey);
  showKey("jev", settings.hasJevKey);
  fields.thinking.checked = settings.thinking;
  fields.usesLmStudioToken.checked = settings.hasLmStudioToken;
  if (settings.hasLmStudioToken)
    fields.lmStudioToken.placeholder = "Saved. Type to replace it";
  const chosen = () => Object.fromEntries(new FormData(form));
  /** @param {string} name */
  const isTicked = (name) => fields[name]?.checked ?? false;
  /**
   * Whether to forget a provider's key. The box counts only while it is on
   * show: ticking it and then choosing another provider hides it.
   *
   * @param {keyof typeof remoteEngines} provider
   */
  const forgets = (provider) =>
    chosen().provider === provider &&
    isTicked(remoteEngines[provider].forgetField);
  /** The chosen provider if it sends mail away, or undefined. */
  const remote = () => remoteEngines[String(chosen().provider)];
  /** Whether saving would send mail away, so the user must agree first. */
  const sendsMail = () => Boolean(remote()) && !isTicked(remote().forgetField);
  /** Whether the box for LM Studio's token is ticked, and on show. */
  const usesToken = () =>
    chosen().provider === "lmStudioChat" && isTicked("usesLmStudioToken");
  /** Whether this form is still in front of the user. */
  const isOpen = () => form.isConnected && $("#dialog").open;
  const update = () => {
    // A part can belong to several providers.
    $$("[data-provider]").forEach(
      (part) =>
        (part.hidden = !part.dataset.provider
          .split(" ")
          .includes(String(chosen().provider))),
    );
    const engine = remote();
    $("#lmStudioTokenFields").hidden = !isTicked("usesLmStudioToken");
    // Ticking the box promises a token. A hidden field must never be required,
    // or the form couldn't be sent, and nothing would say why.
    fields.lmStudioToken.required = usesToken() && !settings.hasLmStudioToken;
    $("#keptUntilQuit").hidden =
      !(engine || usesToken()) || settings.persistent;
    $("#disclosure").hidden = !sendsMail();
    $("#disclosure [data-company]").textContent = engine?.company ?? "";
    $("#disclosure [data-engine]").textContent = engine?.engine ?? "";
    $("#saveSorting").textContent = sendsMail()
      ? `Agree and send mail to ${remote().recipient}`
      : "Save";
  };
  form.onchange = update;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const {
      provider,
      ollamaChatModel,
      ollamaDecisionModel,
      lmStudioChatModel,
      claudeModel,
      claudeKey,
      jevKey,
      lmStudioToken,
    } = chosen();
    const isOff = provider === "off";
    $("#saveSorting").disabled = true;
    try {
      await api("/api/sorting", {
        enabled: !isOff,
        // Off remembers the engine last chosen, for the next time.
        provider: isOff ? settings.provider : provider,
        ollamaChatModel: String(ollamaChatModel).trim(),
        ollamaDecisionModel: String(ollamaDecisionModel).trim(),
        lmStudioChatModel: String(lmStudioChatModel).trim(),
        thinking: isTicked("thinking"),
        claudeModel,
        preferences: fields.preferences.value,
        // Every key is sent, even for a provider not chosen, so none is lost.
        claudeKey,
        jevKey,
        // Unless its box was cleared again after it was typed.
        lmStudioToken: isTicked("usesLmStudioToken") ? lmStudioToken : "",
        forgetClaudeKey: forgets("claude"),
        forgetJevKey: forgets("jev"),
        forgetLmStudioToken:
          provider === "lmStudioChat" && !isTicked("usesLmStudioToken"),
        // The button said so, right below the explanation.
        consent: sendsMail(),
      });
      if (isOpen()) close();
      saved();
    } catch (error) {
      if (!isOpen()) return failed(error);
      $("#sortingError").textContent = error.message;
      $("#sortingError").hidden = false;
      $("#saveSorting").disabled = false;
    }
  };
  update();
  $("#dialog").showModal();
}
