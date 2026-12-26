// The sign-in screen, shown whenever there is no inbox to show.
import { api } from "./api.js";
import { $, esc } from "./dom.js";
import {
  gmailApiUrl,
  googleConsoleUrl,
  googlePermissionsUrl,
} from "./links.js";

/** How long to wait between checks on a sign-in begun before a reload. */
const pollPauseMs = 1000;
/** Google's client files are far smaller. Anything longer is another file. */
const fileLimit = 100_000;

const link = (url, text) =>
  `<a class="button" href="${esc(url)}" target="_blank" rel="noopener">${text} ↗</a>`;

/** The page that helps with a problem, where there is one. */
const remedies = {
  gmail_api_disabled: ({ projectId }) =>
    link(gmailApiUrl(projectId), "Turn on the Gmail API"),
  revoke_failed: () => link(googlePermissionsUrl, "Open Google permissions"),
};

const notice = (state, problem) =>
  problem
    ? `<div class="notice" role="alert"><p>${esc(problem.message)}</p>${remedies[problem.code]?.(state) ?? ""}</div>`
    : "";

/** @param {{ title: string, text: string, control: string, done?: boolean }} step */
function step({ title, text, control, done = false }) {
  return `<li${done ? ' class="complete"' : ""}><div><h2>${title}</h2><p>${text}</p></div>${control}</li>`;
}

function setup({ client, projectId }) {
  const hasClient = client === "own";
  return `<ol class="steps">${[
    step({
      title: "Create a Google client",
      text: hasClient
        ? "You can change it in Google’s console."
        : "Open Google’s console with the Gmail account you want to sift, and set up Personal mode. Create a client of the type “Desktop app”, then download its JSON file. Google shows the secret only once.",
      control: link(googleConsoleUrl, "Open Google’s console"),
      done: hasClient,
    }),
    step({
      title: "Add the file",
      text: hasClient
        ? `Using the client from <strong>${esc(projectId ?? "your project")}</strong>.`
        : "Drop the JSON file anywhere in this window, or choose it.",
      control: `<button id="chooseFile">${hasClient ? "Use another file" : "Choose file"}</button>`,
      done: hasClient,
    }),
    step({
      title: "Turn on the Gmail API",
      text: "Google leaves it off in a new project.",
      control: link(gmailApiUrl(projectId), "Open the Gmail API page"),
    }),
  ].join("")}</ol>`;
}

/**
 * What the user must know about the session before. It stays for as long as this
 * screen does, whatever else goes wrong, as it is true until they sign in.
 *
 * @type {string | null}
 */
let warning = null;

const signedOut = (state, problem) => `
  <h1>Connect your Gmail account</h1>
  ${notice(state, warning && { message: warning })}
  ${notice(state, problem)}
  ${
    state.client === "built_in"
      ? `<details><summary>Use your own Google client instead</summary>${setup(state)}</details>`
      : `<p>Sift signs in with a Google client that belongs to you. You set it up once.</p>${setup(state)}`
  }
  <p id="dataUse">Sift asks Google for permission to read, label, archive and send mail. It shows you your unread messages, changes them when you say so, and sends the unsubscribe requests you ask for. Sorting your mail into categories is off unless you turn it on in AI settings. With an Ollama or LM Studio engine, a model on your computer does the sorting. All of this happens on your computer, unless you agree to sort an account’s mail with Claude or Jev instead. Your mail is never sent to the people who make Sift.</p>
  ${state.persistent ? "" : "<p>This computer has nowhere secure to keep your sign-in, so Sift will ask again each time it starts.</p>"}
  <div class="connect-actions">
    <button id="signIn" class="primary" ${state.client ? "" : "disabled"}>Sign in with Google</button>
    <button id="sample">Try a sample inbox</button>
  </div>`;

const signingIn = () => `
  <h1>Finish in your browser</h1>
  <p>Google’s sign-in page is open in your browser. Choose your account and approve access, then come back here.</p>
  <div class="connect-actions"><button id="cancel">Cancel</button></div>`;

/**
 * Show the screen for a session, along with anything that has gone wrong.
 *
 * @param {import("../src/auth/session.js").SessionState} state
 * @param {{ code?: string, message: string } | null} [problem]
 */
function show(state, problem = state.notice) {
  const waiting = state.status === "signing_in";
  $("#connectPanel").innerHTML = waiting
    ? signingIn()
    : signedOut(state, problem);
  if (waiting) {
    $("#cancel").onclick = async () => {
      await api("/api/session/cancel", {});
      await update();
    };
    $("#cancel").focus();
    return;
  }
  $("#chooseFile").onclick = () => $("#clientFile").click();
  $("#signIn").onclick = () => signIn(state);
  $("#sample").onclick = async () => {
    await api("/api/session/demo", {});
    location.reload();
  };
}

/** Show the session as it is now: the inbox, if there is one. */
async function update(problem) {
  const state = await api("/api/session");
  // Starting afresh leaves nothing behind from the screen or account before.
  if (state.status === "signed_in") location.reload();
  else show(state, problem ?? state.notice);
}

async function signIn(state) {
  show({ ...state, status: "signing_in" });
  let problem;
  try {
    await api("/api/session/sign-in", {});
  } catch (error) {
    // Whatever cancelled it has already shown what comes next.
    if (error.code === "sign_in_cancelled") return;
    problem = error;
  }
  await update(problem);
}

/** @param {File | undefined} file */
async function useClientFile(file) {
  if (!file) return;
  try {
    const text = await file.slice(0, fileLimit).text();
    show(await api("/api/session/client", { file: text }));
    $("#signIn").focus();
  } catch (error) {
    await update(error);
  }
}

/**
 * Take over the page until somebody signs in.
 *
 * @param {import("../src/auth/session.js").SessionState} state
 * @param {string | null} [message] Something to say about the session before.
 */
export async function showConnect(state, message = null) {
  warning = message;
  $("#clientFile").onchange = ({ target }) => {
    useClientFile(target.files[0]);
    // Choosing the same file again should count as a new choice.
    target.value = "";
  };
  document.addEventListener("dragover", (event) => event.preventDefault());
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    useClientFile(event.dataTransfer?.files[0]);
  });
  show(state);
  while (state.status === "signing_in") {
    await new Promise((resolve) => setTimeout(resolve, pollPauseMs));
    state = await api("/api/session");
    if (state.status !== "signing_in") await update();
  }
}
