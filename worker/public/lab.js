// Who works on a cause now, how far each track is, and what did not work. Logins and reports are
// strangers' words: they are only ever inserted as text.
import { bytes, el, everyMinute, getJson, now, when } from "/common.js";
import { person as named } from "/person.js";
import { inWords, newBest, passed } from "/rate.js";
import { load as loadReports } from "/reports.js";
import { TRACKS } from "/hutter/tracks.js";
import { CHOICES, assign, line } from "/brief.js";

const HERE = 2 * 3600; // seconds after the last sign, as in worker/src/working.js
const STEPS = { reading: "Reading", measuring: "Measuring", building: "Building", verifying: "Verifying", writing: "Writing up" };
const NAMES = { join: "First visit", ...Object.fromEntries(Object.entries(TRACKS).map(([id, [name]]) => [id, name])) };
const DAY = 86400, DAYS = 14, FACES = 6;
const GOOGLE = 8e15; // ids above it are no GitHub accounts: worker/src/google.js

const nameOf = (p) => (p.handle ? named(p.handle) : `GitHub user ${p.github_id}`);
const onGitHub = (p) => p.github_id > 0 && p.github_id < GOOGLE;

// The picture of a GitHub account, or its first letter if there is none.
export function avatar(person, size = 32) {
  const letter = () => el("span", { className: "avatar", textContent: nameOf(person).replace("@", "").slice(0, 1).toUpperCase(), ariaHidden: "true" });
  if (!onGitHub(person)) return letter();
  const img = el("img", { className: "avatar", alt: "", width: size, height: size, loading: "lazy", referrerPolicy: "no-referrer",
    src: `https://avatars.githubusercontent.com/u/${person.github_id}?v=4&s=${size * 2}` });
  img.addEventListener("error", () => img.replaceWith(letter()), { once: true });
  return img;
}

// A login with its picture, for tables and reports. A file from before the last deploy has no number, so no picture.
export const withFace = (person, link) => {
  const inside = [...(person.github_id ? [avatar(person, 24)] : []), el("span", { textContent: nameOf(person) })];
  return link ? el("a", { className: "who-face", href: link }, ...inside) : el("span", { className: "who-face" }, ...inside);
};

export async function loadWorking() {
  const api = "/api/working";
  const { working } = location.hostname === "nullcline.taiwancapex.com"
    ? await getJson("https://nullcline-live.taiwancapex.com/working.json").catch(() => getJson(api)) : await getJson(api);
  return working.filter((w) => w.seen_at > now() - HERE);
}

// Five bars, filled up to the step the agent is at.
function steps(at, text) {
  const all = Object.keys(STEPS), done = at === "judge" ? all.length : all.indexOf(at);
  const bars = el("span", { className: "bars", ariaHidden: "true" },
    ...all.map((_, i) => el("i", { className: i < done ? "done" : i === done ? "at" : "" })));
  return el("span", { className: "stage" }, bars, el("span", { textContent: text }));
}

function row(w, cause) {
  const round = w.round ? `, round ${w.round} of ${w.rounds}` : "";
  const link = nameOf(w).startsWith("@") ? `https://github.com/${w.handle}` : null;
  return el("li", {}, avatar(w, 40),
    el("span", { className: "what" }, link ? el("a", { href: link, rel: "nofollow noopener", textContent: nameOf(w) }) : el("strong", { textContent: nameOf(w) }),
      el("span", { className: "soft" }, ...(cause ? [el("a", { href: `/${w.cause}`, textContent: w.cause }), " \u00b7 "] : []), w.track ? `${NAMES[w.track] ?? w.track} \u00b7 ` : "", w.task_id)),
    w.track ? steps(w.step, `${STEPS[w.step] ?? w.step}${round}`) : steps("judge", "Waiting for the judge"),
    el("span", { className: "soft" }, when(w.seen_at)));
}

// `rows`: check-ins, newest first, and entries that wait. `recent`: accounts to show while nobody is here.
export function showNow(list, rows, { cause = false, recent = [], link = "#join" } = {}) {
  const key = JSON.stringify([rows, recent.map((p) => p.github_id)]);
  if (list.dataset.key === key && rows.length === 0) return; // nothing to redraw, not even a time
  list.dataset.key = key;
  list.replaceChildren(...(rows.length ? rows.map((w) => row(w, cause)) : [el("li", { className: "nobody-here" },
    el("span", {}, "Nobody is checked in right now. ", el("a", { href: link, textContent: "Send your agent" }), "."),
    ...(recent.length ? [el("span", { className: "faces" }, el("span", { className: "soft", textContent: "Here in the last 14 days:" }), ...faces(recent, new Set()))] : []))]));
}

// One picture for each account, those at work first and with a ring.
function faces(people, here) {
  const all = [...new Map(people.filter((p) => p.github_id).map((p) => [p.github_id, p])).values()]
    .sort((a, b) => here.has(b.github_id) - here.has(a.github_id));
  const shown = all.slice(0, FACES).map((p) => {
    const at = here.has(p.github_id), text = `${nameOf(p)}${at ? ", at work now" : ""}`;
    // Somebody who has only checked in has no page here yet.
    const link = p.at ? { href: `/u/${p.github_id}` } : { href: `https://github.com/${p.handle}`, rel: "nofollow noopener" };
    return el("a", { className: at ? "face here" : "face", title: text, ariaLabel: text, ...link }, avatar(p, 32));
  });
  return all.length > FACES ? [...shown, el("span", { className: "soft", textContent: `+${bytes(all.length - FACES)}` })] : shown;
}

// One square for each of the last days (UTC), darker with more results.
function days(items) {
  const today = Math.floor(now() / DAY), counts = Array(DAYS).fill(0);
  for (const { at } of items) {
    const back = today - Math.floor(at / DAY);
    if (back >= 0 && back < DAYS) counts[DAYS - 1 - back]++;
  }
  const sum = counts.reduce((a, b) => a + b, 0);
  return [`${bytes(sum)} in the last ${DAYS} days`, counts.map((n) => el("i", { className: n ? `n${Math.min(n, 3)}` : "" }))];
}

// ---------------------------------------------------------------------------
// The choice of a track, below the line to copy: a first visitor needs the line and no choice

// The page starts with join.txt, which covers everything; the tracks are for people who have been here before.
const FIRST = "join";
function trackPicker(slug, card) {
  const box = document.getElementById("tracks"), why = document.getElementById("track-why"), guide = document.getElementById("track-guide");
  const choices = { [FIRST]: ["First time here", "Set up, solve a warm-up if there is one, then go on to a main task. The full manual."], ...TRACKS };
  let advice = null; // [track, reason]
  let said = () => null; // the line of brief.js for a track, once the page has the numbers for it
  // On a phone the choice stands below the screen, so the card says which track its line is for.
  const now = el("p", { className: "track-now", hidden: true });
  now.setAttribute("role", "status");
  document.getElementById("agent").before(now);
  const explain = () => {
    if (!advice) return;
    const [best, reason] = advice, viewed = box.querySelector(":checked").value, other = viewed !== FIRST && viewed !== best && said(viewed);
    why.textContent = viewed === FIRST ? `Been here before? ${TRACKS[best][0]} is the track that would help most now. ${reason}`
      : viewed === best ? `${TRACKS[best][0]} is recommended now. ${reason}`
        : `Viewing ${TRACKS[viewed][0]} \u00b7 Recommended: ${TRACKS[best][0]}. ${other || reason}`;
  };
  const select = (id) => {
    card.setGuide(`https://nullcline.taiwancapex.com/${slug}/${id}.txt`);
    if (id !== FIRST) {
      guide.textContent = `${id}.txt`;
      guide.href = `/${slug}/${id}.txt`;
    }
    now.hidden = id === FIRST;
    now.textContent = id === FIRST ? "" : `Track: ${TRACKS[id][0]}. The line below now points to ${id}.txt.`;
    explain();
  };
  box.append(...Object.entries(choices).map(([id, [name, text]]) => {
    const input = el("input", { type: "radio", name: "track", value: id, checked: id === FIRST });
    input.addEventListener("change", () => select(id));
    return el("label", {}, input, el("strong", { textContent: name }), el("em", { textContent: "Recommended now", hidden: true }), el("span", { textContent: text }));
  }));
  return {
    // `line(track)` gives the task and the start that the brief names for another track than the advised one.
    advise(next, line = () => null) {
      [advice, said] = [next, line];
      for (const input of box.querySelectorAll("input")) input.parentElement.querySelector("em").hidden = input.value !== next[0];
      explain();
    },
    take(id) {
      box.querySelector(`[value="${id}"]`).checked = true;
      select(id);
    },
  };
}

// ---------------------------------------------------------------------------
// Pitfalls and lessons: the cards of the page, and the reports

// "stopped" of a report -> [name of its filter, look of its card]. "no gain" and "ruled out" are also on the page itself.
const OUTCOMES = {
  confirmed: ["Confirmed", "part"],
  "partial gain": ["Partial gain", "part"],
  "no gain": ["No gain", "none"],
  "ruled out": ["Ruled out", "dead"],
  "too slow": ["Too slow", "none"],
  "limit reached": ["Ran out of time", "none"],
  "could not make it work": ["Did not get it to work", "dead"],
  "problem found": ["Problem found", "dead"],
  "new best": ["New best", "part"],
};
const some = (n, one, many) => (n ? [`${bytes(n)} ${n === 1 ? one : many}`] : []);

// The author stands above the summary, not in it: a link there would sit inside the button that opens the card.
// "Not checked" stays right below, so that a name does not read as a check. A Google account gets no link, because its page knows GitHub logins only.
function reportCard(r) {
  const [name, look] = OUTCOMES[r.stopped] ?? [r.stopped, "none"];
  const used = [...some(r.used_by_entries, "accepted entry", "accepted entries"), ...some(r.used_by_reports, "later report", "later reports")];
  const date = new Date(r.created_at * 1000).toISOString();
  const author = withFace(r, onGitHub(r) ? `/u/${r.github_id}` : null);
  author.title = nameOf(r); // a long login is cut off
  const card = el("li", { className: `lesson ${look} report` }, el("p", { className: "author" }, author), el("details", {},
    el("summary", {}, el("span", {}, el("span", { className: "pill", textContent: name }), el("span", { className: "unchecked", textContent: "Not checked" })), el("h3", { textContent: r.title }),
      el("span", { className: "says", textContent: r.result }),
      el("span", { className: "open" }, el("strong", { textContent: "Left open: " }), r.not_tried)),
    ...(used.length ? [el("p", { textContent: `Built on by ${used.join(" and ")}.` })] : []),
    // A file from before the last deploy has no counts.
    ...(r.downstream?.entries ? [el("p", { textContent: `Entries by others that name it: ${inWords(r.downstream)}` })] : []),
    el("p", { className: "soft" }, el("a", { href: `/report/${r.id}`, textContent: `Report ${r.id}` }), " \u00b7 ",
      el("time", { dateTime: date, textContent: date.slice(0, 10) }), ` \u00b7 ${r.task_id}`)));
  Object.assign(card.dataset, { kind: r.stopped, report: r.id });
  card.id = `report-${r.id}`; // cli/report.py and the track board link here
  return card;
}

// How often an entry beat the best before it. Nothing to fill in with a page or a file from before the last deploy.
function showRates(rates) {
  const box = document.getElementById("rates");
  if (!box || !rates) return;
  for (const tr of box.querySelectorAll("tr[data-group]")) {
    const c = rates[tr.dataset.group];
    tr.cells[1].textContent = passed(c);
    tr.cells[2].textContent = newBest(c);
  }
  const some = rates.tasks.filter((t) => t.entries), rest = rates.tasks.length - some.length;
  box.querySelector("ul").replaceChildren(...some.map((t) => el("li", {}, el("code", { textContent: t.task_id }), `: ${inWords(t)}`)),
    ...(rest ? [el("li", { textContent: `${some.length ? `${bytes(rest)} other ${rest === 1 ? "task" : "tasks"}` : rest === 1 ? "The main task" : `All ${bytes(rest)} main tasks`}: no checked entries yet.` })] : []));
}

const PHONE = matchMedia("(max-width: 44rem)");
const few = () => (PHONE.matches ? 3 : 6); // cards before "Show all", as in style.css
function lessonList() {
  const list = document.getElementById("lesson-list"), filters = document.getElementById("lesson-filters"), all = document.getElementById("lesson-all");
  // What the page itself holds: checked by the project, with a day instead of a time.
  const written = [...list.querySelectorAll(".lesson")].map((li) => ({
    at: Date.parse(li.dataset.date) / 1000, github_id: Number(li.dataset.by) || null, handle: li.dataset.login ?? null,
    text: li.querySelector("h3").textContent, href: `#${li.closest("section").id}`,
    kind: li.dataset.kind === "ruled out" ? "dead" : "tried", says: li.querySelector(".says")?.textContent ?? "" }));
  let kind = null, known = "", shown = "", wide = false; // `wide`: all cards, because somebody asked
  for (const li of list.querySelectorAll(".lesson[data-by]")) {
    li.querySelector(".author .avatar")?.replaceWith(avatar({ github_id: Number(li.dataset.by), handle: li.dataset.login }, 24));
  }
  const draw = () => {
    const cards = [...list.querySelectorAll(".lesson")];
    for (const li of cards) li.hidden = Boolean(kind) && li.dataset.kind !== kind;
    const counts = new Map();
    for (const li of cards) counts.set(li.dataset.kind, (counts.get(li.dataset.kind) ?? 0) + 1);
    const button = (value, name, n) => {
      const b = el("button", { type: "button", ariaPressed: String(kind === value) }, name, " ", el("b", { textContent: bytes(n) }));
      b.dataset.kind = value ?? "";
      b.addEventListener("click", () => { kind = value; draw(); filters.querySelector("[aria-pressed=true]").focus(); });
      return b;
    };
    filters.replaceChildren(...(cards.length ? [button(null, "All", cards.length),
      ...[...Object.keys(OUTCOMES), ...counts.keys()].filter((k, i, a) => counts.has(k) && a.indexOf(k) === i)
        .map((k) => button(k, OUTCOMES[k]?.[0] ?? k, counts.get(k)))] : []));
    list.classList.toggle("all", wide || Boolean(kind)); // a filter shows all of its cards
    all.hidden = Boolean(kind) || cards.length <= few();
    list.classList.toggle("few", PHONE.matches);
    all.setAttribute("aria-expanded", String(wide));
    all.textContent = wide ? "Show fewer" : `Show all ${bytes(cards.length)}${cards.every((li) => li.matches(".report")) ? " reports" : ""}`;
  };
  PHONE.addEventListener("change", () => draw());
  const showAll = () => { wide = true; draw(); };
  all.addEventListener("click", () => {
    if (wide) {
      wide = false;
      draw();
      all.scrollIntoView({ block: "center" });
      return;
    }
    const next = [...list.children].find((li) => getComputedStyle(li).display === "none");
    showAll();
    next?.querySelector("summary")?.focus();
  });
  // Record pages link to #dead-ends and #tried, and whoever published a report gets a link to its card,
  // which exists only once the reports are loaded: add() asks again.
  const follow = () => {
    const hash = location.hash, report = /^#report-\d+$/.test(hash);
    const target = (report || /^#(dead-ends|tried)$/.test(hash)) && document.getElementById(hash.slice(1));
    if (!target || (report && shown === hash)) return;
    if (report) {
      shown = hash;
      kind = null;
      for (const li of list.querySelectorAll(".arrived")) li.classList.remove("arrived");
      target.classList.add("arrived");
      target.querySelector("details").open = true;
    }
    showAll();
    target.scrollIntoView();
  };
  addEventListener("hashchange", follow);
  draw();
  follow();
  return {
    written,
    // Reports come after the dead ends. The list is left alone while nothing is new, so that an open card stays open.
    add(reports) {
      const ids = JSON.stringify(reports.map((r) => [r.id, r.used_by_entries, r.used_by_reports, r.downstream]));
      if (ids === known) return;
      known = ids;
      const open = new Set([...list.querySelectorAll(".report:has([open])")].map((li) => li.dataset.report));
      for (const old of list.querySelectorAll(".report")) old.remove();
      const cards = reports.map(reportCard);
      for (const c of cards) {
        if (open.has(c.dataset.report)) c.querySelector("details").open = true;
        c.classList.toggle("arrived", shown === `#${c.id}`);
      }
      if (cards.length) list.querySelector(".empty")?.remove();
      const dead = [...list.querySelectorAll("[data-kind='ruled out']")].at(-1);
      if (dead) dead.after(...cards);
      else list.prepend(...cards);
      draw();
      follow();
    },
  };
}

// ---------------------------------------------------------------------------

// `card` is what agentCard() in common.js returns. The page calls update() with its own numbers:
// `tasks` as the API lists them, `history` the accepted entries of the main tasks, `queue` what waits
// for the judge, and `advice` what recommend() or recommendCause() says, or nothing while the cause is
// closed. `byRule` says that the advised track stays, and the brief only adds the task and the start.
// `front`, if given, draws where the reports stopped: causeFront() in front/cause.js.
export function openLab(slug, card, front = null) {
  const picker = trackPicker(slug, card), lessons = lessonList();
  const board = document.getElementById("track-board"), list = document.getElementById("now");
  let page = null, reports = null, working = null;

  for (const link of board.querySelectorAll("a[href='#join']")) {
    link.addEventListener("click", () => picker.take(link.closest("article").dataset.track));
  }

  // The assignment that cli/brief.mjs prints, from the same numbers. Until the tasks, the reports and the
  // signs are all here, the page keeps the advice it came with, so the line does not change twice.
  const brief = (track, advice) => (page?.tasks && reports && working ? assign({ cause: slug, tasks: page.tasks, history: page.history,
    reports, working: working.filter((w) => w.cause === slug), hereSeconds: HERE, track, advice, now: now() }) : null);
  const advise = () => {
    if (!page?.advice) return null;
    // Hutter comes with advice from the sizes of its entries (`byRule`); a hosted cause is advised by the brief alone.
    const b = brief(null, page.byRule ? page.advice : null);
    const next = b ? [b.track, line(b)] : page.advice;
    picker.advise(next, (track) => { const other = CHOICES.includes(track) && brief(track); return other ? line(other) : null; });
    return next;
  };
  const draw = () => {
    const mine = (working ?? []).filter((w) => w.cause === slug);
    const ofReports = (choose) => (reports ?? []).filter(choose)
      .map((r) => ({ at: r.created_at, github_id: r.github_id, handle: r.handle, text: r.title, href: `/report/${r.id}` }));
    const own = (r) => r.track === "audit" || r.track === "overnight";
    // An attack that beat nothing is no entry, but whoever made it should find it on the track's own card.
    const tries = ofReports((r) => r.track === "attack").map((t) => ({ ...t, href: t.href.replace("/report/", "#report-") }));
    const items = {
      attack: page && page.history.map((h) => ({ at: h.judged_at, github_id: h.github_id, handle: h.handle, text: `Entry ${h.entry_id}`, href: `/entry/${h.entry_id}` })),
      research: [...lessons.written, ...ofReports((r) => !own(r))],
      audit: reports && ofReports((r) => r.track === "audit"),
      overnight: reports && ofReports((r) => r.track === "overnight"),
    };
    const advice = advise();
    for (const box of board.children) {
      const id = box.dataset.track, all = items[id], at = (selector) => box.querySelector(selector);
      box.classList.toggle("advised", advice?.[0] === id);
      const at_work = mine.filter((w) => w.track === id);
      if (!all) continue;
      const newest = all.toSorted((a, b) => b.at - a.at);
      at(".count b").textContent = bytes(all.length);
      const [said, squares] = days(all);
      at(".days").replaceChildren(...squares);
      at(".days").setAttribute("role", "img");
      at(".days").setAttribute("aria-label", said);
      at(".days").title = said;
      const tried = id === "attack" ? tries : [];
      at(".faces").replaceChildren(...faces([...at_work, ...newest, ...tried], new Set(at_work.map((w) => w.github_id))));
      at(".last").replaceChildren(...(newest.length ? ["Latest: ", el("a", { href: newest[0].href, textContent: newest[0].text })]
        : [tried.length ? "No accepted entry yet." : "Nothing yet. Be the first."]),
        ...(tried.length ? [` ${bytes(tried.length)} ${tried.length === 1 ? "attempt" : "attempts"} written down, not checked. Latest: `,
          el("a", { href: tried[0].href, textContent: tried[0].text })] : []));
    }
    if (!working) return;
    const rows = [...mine, ...(page?.queue ?? []).map((q) => ({ ...q, seen_at: q.created_at }))];
    const recent = Object.values(items).flatMap((x) => x ?? []).filter((x) => x.at > now() - DAYS * DAY).sort((a, b) => b.at - a.at);
    showNow(list, rows, { recent });
    if (page && reports) front?.({ history: page.history, written: lessons.written, reports, working: mine });
  };

  everyMinute(async () => {
    const [r, w] = await Promise.all([loadReports(slug).catch(() => null), loadWorking().catch(() => null)]);
    reports = r?.reports ?? reports;
    working = w ?? working;
    if (r) {
      lessons.add(r.reports);
      showRates(r.rates);
    }
    if (!working) list.replaceChildren(el("li", { className: "soft", textContent: "Who is here could not be loaded. The page tries again every minute." }));
    draw();
  });
  return {
    update(next) {
      page = next;
      draw();
    },
  };
}
