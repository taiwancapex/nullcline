// Shared by every page. Text from contributors is only ever inserted as text,
// never as HTML.
const HUTTER = location.hostname === "nullcline.taiwancapex.com"
  ? "https://nullcline-live.taiwancapex.com/hutter.json" // a file in R2: costs no Worker requests
  : "/api/hutter";

// Browsers that a script drives say so themselves. Their visits, our own tests above all, stay out of
// Cloudflare's visitor counts; nothing else about a visitor is looked at.
if (globalThis.navigator?.webdriver || /Headless/.test(globalThis.navigator?.userAgent)) {
  const counts = (url) => /\/cdn-cgi\/rum/.test(url), beacon = navigator.sendBeacon?.bind(navigator), { open } = XMLHttpRequest.prototype;
  if (beacon) navigator.sendBeacon = (url, data) => counts(url) || beacon(url, data);
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (counts(url)) this.send = () => {};
    return open.call(this, method, url, ...rest);
  };
}

export const $ = (id) => document.getElementById(id);
export const bytes = (n) => n.toLocaleString("en-US");
export const compact = (n) => n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 }); // 1.2M
export const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
export const now = () => Date.now() / 1000;
export const utc = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ");

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// Fills in a number that was still loading by counting up to it. Later changes are shown at once.
// Not for a best size: on the way up it would show a record that nobody has.
const counted = new WeakSet();
export function countUp(node, n, text = bytes) {
  const first = !counted.has(node);
  counted.add(node);
  node.dataset.n = n;
  node.textContent = text(n);
  if (!first || n < 2 || calm() || document.hidden) return;
  const start = performance.now();
  const step = (time) => {
    const t = Math.min(1, Math.max(0, time - start) / 700);
    if (node.dataset.n !== String(n)) return; // a newer number is there
    node.textContent = text(Math.round(n * (1 - (1 - t) ** 4)));
    if (t < 1 && !document.hidden) requestAnimationFrame(step);
    else node.textContent = text(n);
  };
  requestAnimationFrame(step);
}

// Adds the class "seen" once `node` is on the screen. Until then style.css may hold back its picture.
const entering = new IntersectionObserver((all) => {
  for (const { target, isIntersecting } of all) if (isIntersecting) { target.classList.add("seen"); entering.unobserve(target); }
}, { threshold: 0.25 });
export function onEnter(node) {
  node.classList.add("enters");
  entering.observe(node);
}

export function ago(seconds) {
  const minutes = Math.max(0, Math.round((now() - seconds) / 60));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
}

// The same as an element that shows the exact time on hover.
export const when = (seconds) => el("time", {
  dateTime: new Date(seconds * 1000).toISOString(), title: `${utc(seconds)} UTC`, textContent: ago(seconds),
});

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
export function svg(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

// "Claude Code, Opus 5.6" under a handle: what the submitter says made the entry.
export function madeWith(agent, model) {
  const text = [agent, model].filter(Boolean).join(", ");
  return text ? [el("br"), el("span", { className: "soft made", textContent: text })] : [];
}

// "no-cache": Cloudflare lets browsers keep a cached API reply for four hours, whatever the Desk says.
async function get(url) {
  const res = await fetch(url, { credentials: "omit", cache: "no-cache" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res;
}
export const getJson = async (url) => (await get(url)).json();

// The snapshot is written every 10 minutes, and after every upload, verdict and judge run.
// It says when; a reply of the API itself does not, and is always current.
export async function getHutter() {
  const res = await get(HUTTER);
  const data = await res.json();
  return { data, at: data.written_at ?? now() };
}

// A hosted cause. In production this is a file in R2, which costs no Worker requests; a
// new cause has none until its first entry. A page that names its kind does not take a file of
// another kind: a Worker from before that kind may have written it. Nor one that lacks a task it
// names in `ids`: the file is written after an entry, so it does not know a task added since.
export async function getCause(slug, kind, ids = []) {
  const api = `/api/cause?slug=${slug}`;
  if (location.hostname !== "nullcline.taiwancapex.com") return getJson(api);
  const file = await getJson(`https://nullcline-live.taiwancapex.com/${slug}.json`).catch(() => null);
  const complete = file && (!kind || file.cause.kind === kind) && ids.every((id) => file.tasks.some((t) => t.id === id));
  return complete ? file : getJson(api);
}

// A cause can have an opening and a closing date, in seconds.
export function causeState({ starts_at: starts, ends_at: ends }) {
  if (starts && now() < starts) return "Opens soon";
  return ends && now() >= ends ? "Closed" : "Live";
}

export function badge(node, text) {
  node.textContent = text;
  node.classList.toggle("on", text === "Live");
}

export const mainTask = (data) => data.tasks.find((t) => !t.warmup);
// Accounts with at least one warm-up. The board holds 50 rows, so a full one may hide more.
export function warmupSolvers({ leaderboard }) {
  return `${bytes(leaderboard.filter((r) => r.warmups > 0).length)}${leaderboard.length >= 50 ? "+" : ""}`;
}
export const waiting = (data) => data.tasks.reduce((n, t) => n + t.pending, 0);
// With an empty queue the judge still runs every 30 minutes, so 15 quiet minutes are a
// problem only while an entry waits.
export function judgeLate(data) {
  const quiet = now() - (data.judge_seen_at ?? 0);
  return quiet > 3600 || (waiting(data) > 0 && quiet > 15 * 60 && now() - (data.queue?.[0]?.created_at ?? 0) > 15 * 60);
}
export const savedBytes = (task) => (task.baseline_bytes - task.best_bytes) * task.copies;

// The last row of a board: a link to the card that starts an agent, and the badge that comes of it.
export const openSeat = (columns) => el("tr", { className: "open-seat" }, el("td", { colSpan: columns }, el("div", {},
  el("a", { href: "#join", textContent: "Your agent here" }),
  el("span", { className: "soft", textContent: "Copy the line above into your agent. Its first verified entry puts you on the board and gives you a badge for your README, like this one:" }),
  el("img", { src: "/brand/badge-warmup.svg", alt: "Example badge: 1 warm-up solved", width: 190, height: 22 }))));

// Runs `load` now and every minute, but only while the page is visible.
export function everyMinute(load) {
  let timer, busy = false; // two events in a row must not load everything twice
  const run = async () => {
    clearTimeout(timer);
    if (document.hidden || busy) return;
    busy = true;
    try { await load(); } finally { busy = false; }
    clearTimeout(timer);
    timer = setTimeout(run, 60_000);
  };
  document.addEventListener("visibilitychange", run);
  run();
}

// Tabs with arrow keys. Each tab names its value in data-value.
export function tabs(list, choose) {
  const all = [...list.querySelectorAll("[role=tab]")];
  const select = (tab) => {
    for (const t of all) {
      t.setAttribute("aria-selected", String(t === tab));
      t.tabIndex = t === tab ? 0 : -1;
    }
    choose(tab.dataset.value, tab);
  };
  for (const tab of all) tab.addEventListener("click", () => select(tab));
  list.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = all[(all.indexOf(document.activeElement) + step + all.length) % all.length];
    next.focus();
    select(next);
  });
  return (value) => select(all.find((t) => t.dataset.value === value) ?? all[0]);
}

// A box that is wider than its place scrolls sideways, and then the keyboard has to reach it too.
const reach = new ResizeObserver((all) => {
  for (const box of new Set(all.map(({ target }) => target.closest(".scroll") ?? target))) {
    if (box.scrollWidth > box.clientWidth + 1) box.tabIndex = 0;
    else box.removeAttribute("tabindex");
  }
});
for (const box of document.querySelectorAll(".scroll")) {
  reach.observe(box);
  if (box.firstElementChild) reach.observe(box.firstElementChild); // a table that grows while it loads
}

// Makes `button` copy the text of `code` and say so in `note`. Returns what puts both back.
export function copies(button, code, note, done) {
  let timer;
  const reset = () => {
    clearTimeout(timer);
    button.classList.remove("done");
    button.textContent = "Copy";
    if (!button.disabled) note.textContent = "";
  };
  button.addEventListener("click", async () => {
    reset();
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = "Copied \u2713";
      button.classList.add("done");
      note.textContent = done();
      timer = setTimeout(() => { button.textContent = "Copy"; button.classList.remove("done"); }, 2000);
    } catch {
      getSelection().selectAllChildren(code);
      note.textContent = "The browser blocked copying. The text is selected, so copy it by hand.";
    }
  });
  return reset;
}

// The agent a visitor picked last, so that the next page starts with it. Storage can be switched off.
const AGENT_KEY = "nullcline-agent";
const lastAgent = () => { try { return localStorage.getItem(AGENT_KEY); } catch { return null; } };
const keepAgent = (name) => { try { localStorage.setItem(AGENT_KEY, name); } catch { /* the next page starts with the first tab */ } };

// The card that hands a guide to a coding agent. `box` is a .agent element that names the
// guide in data-guide, and holds a plain link to it until this runs. `commands`, if given,
// adds a first tab for people who run them without an agent.
const EMPTY_FOLDER = "Run this in a terminal, in an empty folder.";
const AGENTS = [
  ["Claude Code", EMPTY_FOLDER, (prompt) => `claude "${prompt}"`, "your terminal"],
  ["Cursor", "Open an empty folder in Cursor and paste this into the agent chat.", (prompt) => prompt, "Cursor's agent chat"],
  ["Codex", EMPTY_FOLDER, (prompt) => `codex "${prompt}"`, "your terminal"],
  ["Gemini CLI", EMPTY_FOLDER, (prompt) => `gemini -i "${prompt}"`, "your terminal"],
];
export function agentCard(box, commands) {
  const panelId = `${box.id}-panel`; // the front page has two of these cards
  const all = commands ? [["Terminal", "Run these in a terminal.", () => commands, "your terminal"], ...AGENTS] : AGENTS;
  const chat = box.dataset.chat ?? "A plain chat window will not work.";
  let guide = box.dataset.guide, more = "", agent = all[0], ready = false;
  const list = el("div", { className: "tabs" }, ...all.map(([name]) => {
    const tab = el("button", { type: "button", textContent: name });
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", panelId);
    tab.dataset.value = name;
    return tab;
  }));
  list.setAttribute("role", "tablist");
  list.setAttribute("aria-label", "Your agent");
  const where = el("p"), code = el("code"), note = el("p", { className: "copy-note" });
  const copy = el("button", { type: "button", className: "copy", textContent: "Copy" });
  const panel = el("div", { id: panelId }, where, el("div", { className: "command" }, code), copy);
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-label", "What to paste");
  note.setAttribute("role", "status");

  const reset = copies(copy, code, note, () => `Copied. Paste it into ${agent[3]}.`);
  const draw = () => {
    const [before, after] = agent[2](`Read ${guide} and follow it.${more}`).split(guide);
    where.textContent = agent[1] + (AGENTS.includes(agent) ? ` ${chat}` : "");
    // The text of the link is the address itself, so the whole line can still be copied.
    code.replaceChildren(before, ...(after === undefined ? [] : [el("a", { href: new URL(guide).pathname, textContent: guide }), after]));
    reset();
    reach.unobserve(code); // measure again: the text changed, the box did not
    reach.observe(code);
  };
  box.replaceChildren(list, panel, note);
  tabs(list, (name, tab) => {
    list.scrollLeft = tab.offsetLeft - list.offsetLeft - 40; // where the row is wider than the card
    agent = all.find((a) => a[0] === name);
    if (ready) keepAgent(name);
    draw();
  })(lastAgent()); // an unknown name selects the first tab
  ready = true;
  return {
    // `extra` is one more sentence for the agent. It goes into a command line, so it never holds the words of a stranger.
    setGuide(url, extra = "") { [guide, more] = [url, extra && ` ${extra}`]; draw(); },
    // With a reason the card cannot be copied; without one it can.
    close(reason = "") { copy.disabled = Boolean(reason); reset(); note.textContent = reason; },
  };
}

// Every page ends with a question about itself, and a long page keeps a button in the corner, because
// few visitors reach the end. The form and the sending are loaded when somebody asks for them.
const feedbackBox = el("div", { className: "feedback" });
const feedbackTab = el("button", { type: "button", className: "feedback-tab", textContent: "Feedback" });
async function feedbackIn(box, button, open) {
  button.disabled = true;
  try {
    (await import("/feedback.js"))[open](box, () => feedbackTab.remove());
  } catch {
    button.disabled = false;
    button.textContent = "That did not work. Try again";
  }
}
function askFeedback() {
  const yes = el("button", { type: "button", textContent: "Yes" });
  const no = el("button", { type: "button", textContent: "No, something is unclear" });
  yes.addEventListener("click", () => feedbackIn(feedbackBox, yes, "sayClear"));
  no.addEventListener("click", () => feedbackIn(feedbackBox, no, "openFeedback"));
  const group = el("div", { className: "feedback-row" }, el("span", { id: "feedback-ask", textContent: "Was this page clear?" }), yes, no);
  group.setAttribute("role", "group");
  group.setAttribute("aria-labelledby", "feedback-ask");
  feedbackBox.append(group);
  document.querySelector("footer").append(feedbackBox);

  // The corner button is there once the top of the page is gone, and leaves when the question at the end shows.
  const top = document.querySelector("main > :first-child") ?? feedbackBox;
  const away = new Map([[top, false], [feedbackBox, true]]);
  const watch = new IntersectionObserver((all) => {
    for (const { target, isIntersecting } of all) away.set(target, !isIntersecting);
    feedbackTab.classList.toggle("up", away.get(top) && away.get(feedbackBox));
  });
  for (const node of away.keys()) watch.observe(node);
  let panel;
  feedbackTab.addEventListener("click", async () => {
    if (!panel) {
      const close = el("button", { type: "button", className: "close", textContent: "Close" });
      const box = el("div", { className: "feedback" });
      panel = el("dialog", { className: "feedback-panel" }, close, box);
      panel.setAttribute("aria-label", "Feedback on this page");
      close.addEventListener("click", () => panel.close());
      panel.addEventListener("click", (event) => { if (event.target === panel) panel.close(); }); // the dark part around it
      document.body.append(panel);
      await feedbackIn(box, feedbackTab, "openFeedback");
      feedbackTab.disabled = false;
      if (!box.firstChild) { // not loaded: the button says so
        panel.remove();
        panel = null;
        return;
      }
    }
    panel.showModal();
  });
  document.body.append(feedbackTab);
}
// The three newest headlines of Hindcast's news page, which also carries what is new here. Without the feed the footer stays as it is.
const HC_NEWS = "https://hindcast.taiwancapex.com/news/feed.json";
export function newsLine(feed, origin = "https://hindcast.taiwancapex.com/news/") {
  const items = (feed?.items ?? []).filter((item) => item?.title && String(item.url).startsWith(origin)).slice(0, 3);
  if (!items.length) return null;
  const line = el("p", { className: "hc-news" }, el("a", { href: origin, textContent: "News" }), ": ");
  items.forEach((item, i) => line.append(i ? " · " : "", el("a", { href: item.url, textContent: item.title })));
  return line;
}
async function showNews(footer) {
  try {
    const line = newsLine(await (await fetch(HC_NEWS, { credentials: "omit" })).json());
    if (line) (feedbackBox.isConnected ? feedbackBox : footer.lastElementChild).before(line);
  } catch { /* the footer already links to Hindcast */ }
}
if (document.querySelector("footer")) {
  askFeedback();
  showNews(document.querySelector("footer"));
}
