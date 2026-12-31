// Public records: /u/<github_id>, /entry/<id>, its picture, the SVG badges, and /report/<id> for what nobody checked.
//
// Only numbers and handles that are already public appear here. Addresses use the GitHub
// id, because a login can be renamed and then registered by someone else.

import { DEAD, DEAD_END_PERCENT, MIN_GAIN, SHARE, WITH_IDEA, ideaUrl, inCause, solvedWarmups, warmup } from "./hutter.js";
import { nowSeconds } from "./http.js";
import { CARD, card } from "./card.js";
import { speed } from "../public/life/engine.js";
import { ROUNDS_MIN_GAIN } from "./rounds.js";
import notes, { attempts, hosts } from "./notes.js";
import { methodOf, reportWithLinks, reportsBy, reportsUsedBy } from "./reports.js";
import { NOTE, inWords } from "../public/rate.js";
import { citation, lineOfEntry } from "./register.js";

export const SITE = "https://nullcline.taiwancapex.com";
const LIVE = "https://nullcline-live.taiwancapex.com";
const BADGE_RETRY_SECONDS = 2 * 3600;
const ID_RE = /^[1-9]\d{0,15}$/;

const badgeKey = (githubId) => `badge/${githubId}.svg`;
// For the submit script and the account's page. An account with accepted work has both.
export const shareLinks = (githubId) => ({
  profile_url: `${SITE}/u/${githubId}`,
  badge_markdown: `[![Nullcline](${LIVE}/${badgeKey(githubId)})](${SITE}/u/${githubId})`,
});
const bytes = (n) => n.toLocaleString("en-US");
export const plural = (n, one, many = `${one}s`) => `${bytes(n)} ${n === 1 ? one : many}`;
export const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);
export const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------------------------------------------------------------------------
// Badge. Compression work, matrix schemes, spaceships, service rounds, answers past a record table and simulation runs are different things, so
// they are never added up: a badge shows records if there are any, else ideas, else schemes, else
// spaceships, else rounds, else answers past a table, else runs, else warm-ups.

// What schemes saved: multiplications if there are any, and additions otherwise.
function savedText({ saved_multiplications: m, saved_additions: a }) {
  return m ? `${plural(m, "multiplication")} saved` : a ? `${plural(a, "addition")} saved` : "";
}

function badgeText({ records, ideas, paid_dead_ends: deadEnds, credit_bytes, schemes, ships, saved_cells, plans, saved_metres, answers, runs, warmups, ...saved }) {
  if (records) return `${plural(records, "record")} · ${plural(credit_bytes, "byte")} saved`;
  if (ideas) return `${plural(ideas, "idea")} used · ${plural(credit_bytes, "byte")} saved`;
  if (deadEnds) return `${plural(deadEnds, "dead end")} ruled out · ${plural(credit_bytes, "byte")} of credit`;
  if (schemes) return [plural(schemes, "matrix scheme"), savedText(saved)].filter(Boolean).join(" · ");
  if (ships) return `${plural(ships, "spaceship")} · ${plural(saved_cells, "cell")} saved`;
  if (plans) return `${plural(plans, "service plan")} · ${plural(saved_metres, "metre")} saved`;
  if (answers) return `${plural(answers, "answer")} past a published table`;
  if (runs) return plural(runs, "verified run");
  if (warmups) return `${plural(warmups, "warm-up")} solved`;
  return null;
}

function badgeSvg(text) {
  const label = "Nullcline";
  // textLength makes the text fit whatever font the reader has.
  const [a, b] = [label, text].map((t) => Math.round(t.length * 6.3));
  const [left, width] = [a + 16, a + b + 32];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="22" viewBox="0 0 ${width} 22" role="img" aria-label="${label}: ${text}">`
    + `<title>${label}: ${text}</title>`
    + `<rect x=".5" y=".5" width="${width - 1}" height="21" rx="3.5" fill="#fff" stroke="#1d4ed8"/>`
    + `<path d="M4 0H${left}V22H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4z" fill="#1d4ed8"/>`
    + `<g font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">`
    + `<text x="8" y="15" fill="#fff" textLength="${a}">${label}</text>`
    + `<text x="${left + 8}" y="15" fill="#0b2545" textLength="${b}">${text}</text></g></svg>`;
}

// credit_bytes is what the boards show: the account's own entries without the shares of
// idea authors and of the finders of dead ends, plus its own shares of both kinds. saved_bytes is the whole of its entries.
async function achievements(env, githubIds) {
  const { results } = await env.DB.prepare(
    `SELECT a.github_id, a.handle, COALESCE(h.records, 0) AS records, COALESCE(h.saved_bytes, 0) AS saved_bytes,
            COALESCE(h.credit_bytes, 0) + COALESCE(i.credit_bytes, 0) + COALESCE(k.credit_bytes, 0) AS credit_bytes, COALESCE(i.ideas, 0) AS ideas,
            COALESCE(i.credit_bytes, 0) AS idea_credit_bytes,
            COALESCE(k.dead_ends, 0) AS paid_dead_ends, COALESCE(k.credit_bytes, 0) AS dead_end_credit_bytes,
            COALESCE(h.schemes, 0) AS schemes, COALESCE(h.saved_multiplications, 0) AS saved_multiplications,
            COALESCE(h.saved_additions, 0) AS saved_additions,
            COALESCE(h.ships, 0) AS ships, COALESCE(h.saved_cells, 0) AS saved_cells,
            COALESCE(h.plans, 0) AS plans, COALESCE(h.saved_metres, 0) AS saved_metres,
            COALESCE(h.answers, 0) AS answers,
            COALESCE(h.warmups, 0) AS warmups, COALESCE(l.verified_compute_tasks, 0) AS runs,
            COALESCE(l.verified_evidence_tasks, 0) AS reviews
       FROM accounts a LEFT JOIN leaderboard l ON l.github_id = a.github_id
            LEFT JOIN (SELECT e.github_id, SUM(e.task_id NOT LIKE 'warmup-%' AND r.entry_id IS NULL AND s.entry_id IS NULL
                                AND p.entry_id IS NULL AND q.entry_id IS NULL) AS records,
                              SUM(e.task_id NOT LIKE 'warmup-%' AND r.entry_id IS NOT NULL) AS schemes,
                              SUM(r.saved_multiplications) AS saved_multiplications, SUM(r.saved_additions) AS saved_additions,
                              SUM(e.task_id NOT LIKE 'warmup-%' AND s.entry_id IS NOT NULL) AS ships, SUM(s.saved_cells) AS saved_cells,
                              SUM(e.task_id NOT LIKE 'warmup-%' AND p.entry_id IS NOT NULL) AS plans, SUM(p.saved_metres) AS saved_metres,
                              SUM(e.task_id NOT LIKE 'warmup-%' AND q.entry_id IS NOT NULL) AS answers,
                              SUM(e.credit_bytes) AS saved_bytes, SUM(e.credit_bytes - ${SHARE} - ${DEAD}) AS credit_bytes,
                              COUNT(DISTINCT CASE WHEN e.task_id LIKE 'warmup-%' THEN e.task_id END) AS warmups
                         FROM ${WITH_IDEA} LEFT JOIN scheme_results r ON r.entry_id = e.id
                              LEFT JOIN life_results s ON s.entry_id = e.id LEFT JOIN rounds_results p ON p.entry_id = e.id
                              LEFT JOIN bestknown_results q ON q.entry_id = e.id
                        WHERE +e.status = 'verified' AND e.github_id IN (SELECT value FROM json_each(?1)) -- + keeps the github_id index
                        GROUP BY e.github_id) h ON h.github_id = a.github_id
            LEFT JOIN (SELECT u.github_id, COUNT(DISTINCT u.idea) AS ideas, SUM(${SHARE}) AS credit_bytes
                         FROM hutter_idea_uses u JOIN hutter_entries e ON e.id = u.entry_id
                        WHERE e.status = 'verified' AND u.share_percent > 0
                          AND u.github_id IN (SELECT value FROM json_each(?1))
                        GROUP BY u.github_id) i ON i.github_id = a.github_id
            LEFT JOIN (SELECT d.github_id, COUNT(*) AS dead_ends, SUM(d.bytes) AS credit_bytes
                         FROM dead_ends d JOIN hutter_entries e ON e.id = d.entry_id
                        WHERE e.status = 'verified' AND d.github_id IN (SELECT value FROM json_each(?1))
                        GROUP BY d.github_id) k ON k.github_id = a.github_id
      WHERE a.github_id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(githubIds)).all();
  return results;
}

// Badges are files in the public bucket. GitHub fetches README images from a few shared
// addresses, which would run into the Worker's limit per address.
// A failure only delays a badge: the hourly run writes recent ones again.
export async function publishBadges(env, githubIds) {
  try {
    if (!githubIds.length) return;
    for (const account of await achievements(env, githubIds)) {
      const text = badgeText(account);
      if (!text) continue;
      await env.PUBLIC.put(badgeKey(account.github_id), badgeSvg(text), {
        httpMetadata: { contentType: "image/svg+xml", cacheControl: "public, max-age=600" },
      });
    }
  } catch (err) {
    console.error(JSON.stringify({ badges: githubIds.length, error: String(err?.message ?? err) }));
  }
}

// The submitter's badge and the idea author's. Runs after the reply to the judge, so a
// failure must not reach it.
export async function publishEntryBadges(env, entryId) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT github_id FROM hutter_entries WHERE id = ?1
        UNION SELECT github_id FROM hutter_idea_uses WHERE entry_id = ?1 AND share_percent > 0
        UNION SELECT github_id FROM dead_ends WHERE entry_id = ?1`).bind(entryId).all();
    await publishBadges(env, results.map((r) => r.github_id));
  } catch (err) {
    console.error(JSON.stringify({ badges_of_entry: entryId, error: String(err?.message ?? err) }));
  }
}

export async function publishTaskBadges(env, taskId, stateHash) {
  const { results } = await env.DB.prepare(
    "SELECT github_id FROM submissions WHERE task_id = ?1 AND state_hash = ?2").bind(taskId, stateHash).all();
  await publishBadges(env, results.map((r) => r.github_id));
}

export async function refreshRecentBadges(env) {
  const { results } = await env.DB.prepare(
    `SELECT github_id FROM hutter_entries WHERE status = 'verified' AND judged_at > ?1
      UNION SELECT u.github_id FROM hutter_idea_uses u JOIN hutter_entries e ON e.id = u.entry_id
             WHERE e.status = 'verified' AND e.judged_at > ?1 AND u.share_percent > 0
      UNION SELECT d.github_id FROM dead_ends d JOIN hutter_entries e ON e.id = d.entry_id
             WHERE e.status = 'verified' AND e.judged_at > ?1
      UNION SELECT github_id FROM leaderboard WHERE updated_at > ?1 LIMIT 200`,
  ).bind(nowSeconds() - BADGE_RETRY_SECONDS).all();
  await publishBadges(env, results.map((r) => r.github_id));
}

// ---------------------------------------------------------------------------
// Pages. They are rendered here so that link previews show the result.
// Everything inserted goes through escape(), except HTML built in this file.

// Puts a button on every text that is there to be copied. The policy allows this script by its
// hash and no other, so nothing that got into a page could run.
const COPY = `for (const pre of document.querySelectorAll("pre[data-copy]")) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = pre.dataset.copy;
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      button.textContent = "Copied";
      setTimeout(() => { button.textContent = pre.dataset.copy; }, 2000);
    } catch { getSelection().selectAllChildren(pre); }
  };
  const row = pre.previousElementSibling;
  if (row?.className === "share") row.append(button);
  else pre.before(button);
}`;
let copyHash;

// `picture` is the text that describes the page's own preview picture, if it has one.
export async function page(title, description, path, body, { status = 200, picture, index = true } = {}) {
  copyHash ??= btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(COPY)))));
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} | Nullcline</title>
<meta name="description" content="${escape(description)}">
<link rel="canonical" href="${SITE}${escape(path)}">
<link rel="icon" type="image/png" href="/brand/icon-64.png">
<meta property="og:site_name" content="Nullcline">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${SITE}${escape(path)}">
<meta property="og:image" content="${SITE}${picture ? `${escape(path)}.png` : "/brand/og.jpg"}">
${picture ? `<meta property="og:image:width" content="${CARD.width}">
<meta property="og:image:height" content="${CARD.height}">
<meta property="og:image:alt" content="${escape(picture)}">
` : ""}<meta name="twitter:card" content="summary_large_image">
<link rel="preload" href="/brand/fonts/inter-v21.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/brand/fonts/space-grotesk-v22.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/records.css">
<header>
  <a class="brand" href="/" aria-label="Nullcline home"><picture><source srcset="/brand/logo-dark-408.webp" media="(prefers-color-scheme: dark)"><img src="/brand/logo-light-408.webp" alt="Nullcline" width="136" height="36"></picture></a>
  <nav aria-label="Main">
    <a href="/#causes">Causes</a>
    <a href="/hutter">Hutter<span class="wide"> Prize</span></a>
    <a href="/fmm">Matrices</a>
    <a href="/sim"><span class="wide">Phase </span>maps</a>
    <a href="/trail">Trail</a>
    <a class="wide" href="https://taiwancapex.com/">TaiwanCapex</a>
  </nav>
</header>
<main class="record">
${body}
</main>
<footer>
  <p>Nullcline is an independent open-source project hosted by <a href="https://taiwancapex.com/">TaiwanCapex</a>, which also runs <a href="https://hindcast.taiwancapex.com/">Hindcast</a>, a ledger of dated tech predictions, and <a href="https://machcone.taiwancapex.com/">Machcone</a>, a map of the packages that depend on a GitHub account's merged work. It is not affiliated with the Hutter Prize.</p>
</footer>
<script>${COPY}</script>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": status === 200 ? "public, max-age=60" : "no-store",
      "content-security-policy": `default-src 'none'; script-src 'sha256-${copyHash}' https://static.cloudflareinsights.com/beacon.min.js/; style-src 'self'; font-src 'self'; img-src 'self'; connect-src ${SITE}/cdn-cgi/rum https://cloudflareinsights.com/cdn-cgi/rum; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "x-content-type-options": "nosniff",
      ...(!index && { "x-robots-tag": "noindex" }),
      "referrer-policy": "strict-origin-when-cross-origin",
      // As in public/_headers, which covers static files only.
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
    },
  });
}

const notFound = (path, text) => page("Nothing here", text, path, `  <h1>Nothing here</h1>\n  <p>${escape(text)}</p>`, { status: 404 });

// worker/forget_account.mjs stores 'removed:<n>'. After a rename that somebody else took over, auth.js stores 'renamed:<id>'.
const isLogin = (handle) => !handle.includes(":");
const person = (row) => (row.handle.startsWith("removed:") ? "a removed account" : isLogin(row.handle) ? `@${row.handle}` : `GitHub user ${row.github_id}`);
const row = (label, html) => `      <tr><th scope="row">${label}</th><td>${html}</td></tr>`;
const table = (rows) => `    <table>\n      <tbody>\n${rows.filter(Boolean).join("\n")}\n      </tbody>\n    </table>`;

const usedBy = (r) => [r.used_by_entries && plural(r.used_by_entries, "entry", "entries"), r.used_by_reports && plural(r.used_by_reports, "report")]
  .filter(Boolean).join(", ") || "nobody yet";

// GET /u/<github_id>; /u/<login> and /u/@<login> redirect there. A login of digits only
// needs the @. An account with neither accepted work nor a report has no page.
// Every try of an account as a dot, oldest on the left, and the latest ones in words. A try earns nothing by itself.
const MAX_TRIES = 200, TRIES_LISTED = 10;
const OUTCOME = {
  verified: ["hit", (t) => `Accepted: <a href="/entry/${t.id}">entry ${t.id}</a>`, () => "accepted"],
  superseded: ["miss", () => "Correct, but no new best", () => "correct, no new best"],
  rejected: ["miss", (t) => `Rejected: ${escape(t.reason ?? "no reason given")}`, () => "rejected"],
  pending: ["wait", () => "Waiting for the judge", () => "waiting for the judge"],
};
function attemptsPart(tries) {
  const count = (status) => tries.filter((t) => t.status === status).length;
  const said = [`${bytes(count("verified"))} accepted`, count("superseded") && `${bytes(count("superseded"))} correct without a new best`,
    count("rejected") && `${bytes(count("rejected"))} rejected`, count("pending") && `${bytes(count("pending"))} waiting for the judge`].filter(Boolean).join(", ");
  const old = [...tries].reverse(), gap = 600 / (old.length + 1), r = Math.min(6, gap / 2.6).toFixed(1);
  const dots = old.map((t, i) => `<circle class="${OUTCOME[t.status][0]}" cx="${((i + 1) * gap).toFixed(1)}" cy="12" r="${r}"><title>${escape(t.task_id)}, ${day(t.at)}: ${OUTCOME[t.status][2]()}</title></circle>`);
  const place = (t) => (t.cause ? `/${escape(t.cause)}#steps` : "/hutter#chart");
  return `  <section>
    <h2>Attempts</h2>
    <p>${tries.length === MAX_TRIES ? `The latest ${MAX_TRIES} entries` : plural(tries.length, "entry", "entries")} sent for main tasks: ${said}. Only an accepted entry earns credit. The others show that the work was done.</p>
    <svg class="tries" viewBox="0 0 600 24" role="img" aria-label="${plural(tries.length, "entry", "entries")} in the order sent: ${said}"><line class="axis" x1="0" x2="600" y1="12" y2="12"/>${dots.join("")}</svg>
    <p class="soft">Oldest on the left. A filled dot was accepted, an open one was not, and a dashed one waits for the judge.</p>
    <div class="scroll"><table class="entries attempts">
      <thead><tr><th>Task</th><th>Date</th><th>Outcome</th></tr></thead>
      <tbody>
${tries.slice(0, TRIES_LISTED).map((t) => `      <tr><td><a href="${place(t)}">${escape(t.task_id)}</a></td><td>${day(t.at)}</td><td>${OUTCOME[t.status][1](t)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${tries.length > TRIES_LISTED ? `    <p class="soft">The latest ${TRIES_LISTED} of ${bytes(tries.length)}.</p>\n` : ""}  </section>`;
}

export async function profilePage({ url, env }) {
  const path = url.pathname;
  const key = path.slice("/u/".length);
  const none = () => notFound(path, "No accepted work is recorded under this address.");
  let id = Number(key);
  if (!ID_RE.test(key)) {
    const login = /^(?:@|%40)?([a-z\d][a-z\d_-]{0,99})$/i.exec(key)?.[1].toLowerCase();
    const account = login && await env.DB.prepare("SELECT github_id FROM accounts WHERE handle = ?1").bind(login).first();
    if (!account) return none();
    id = account.github_id;
  }
  const [account] = await achievements(env, [id]);
  const hosted = Object.hasOwn(hosts, id) ? hosts[id] : [];
  const reports = account ? await reportsBy(env, id) : [];
  // Every entry for a main task, newest first. The page of its cause lists it with the same outcome; warm-ups stay out, as there.
  const tries = account ? (await env.DB.prepare(
    `SELECT e.id, e.task_id, e.status, e.reason, COALESCE(e.judged_at, e.created_at) AS at, ct.cause
       FROM hutter_entries e LEFT JOIN cause_tasks ct ON ct.task_id = e.task_id
      WHERE e.github_id = ?1 AND e.task_id NOT LIKE 'warmup-%' AND e.status IN ('pending', 'verified', 'superseded', 'rejected')
      ORDER BY e.id DESC LIMIT ${MAX_TRIES}`).bind(id).all()).results : [];
  const checked = account && (badgeText(account) || account.reviews);
  // An entry that still waits is no reason for a page: only a judged one is.
  if (!account || !(checked || hosted.length || reports.length || tries.some((t) => t.status !== "pending"))) return none();
  // Only now, or the redirect would tell who has signed in.
  if (String(id) !== key) {
    return new Response(null, { status: 302, headers: { location: `/u/${id}`, "cache-control": "no-store" } });
  }
  const accepted = (columns, only) => env.DB.prepare(
    `SELECT e.id, e.task_id, e.judged_at, ${columns} FROM hutter_entries e LEFT JOIN scheme_results r ON r.entry_id = e.id
            LEFT JOIN life_results s ON s.entry_id = e.id LEFT JOIN rounds_results p ON p.entry_id = e.id
            LEFT JOIN bestknown_results q ON q.entry_id = e.id
      WHERE e.github_id = ?1 AND e.status = 'verified' AND e.task_id NOT LIKE 'warmup-%' AND ${only}
      ORDER BY e.id DESC LIMIT 100`).bind(account.github_id);
  const [{ results: entries }, { results: schemes }, { results: ships }, { results: plans }, { results: answers }, { results: solved }, { results: open }, { results: guests }] = await env.DB.batch([
    accepted("e.total_bytes, e.credit_bytes", "r.entry_id IS NULL AND s.entry_id IS NULL AND p.entry_id IS NULL AND q.entry_id IS NULL"),
    accepted("r.rank, r.additions, r.saved_multiplications, r.saved_additions", "r.entry_id IS NOT NULL"),
    accepted("s.cells, s.saved_cells", "s.entry_id IS NOT NULL"),
    accepted("p.metres, p.saved_metres", "p.entry_id IS NOT NULL"),
    accepted("q.score, q.best_score, (SELECT unit FROM bestknown_tasks WHERE task_id = e.task_id) AS unit", "q.entry_id IS NOT NULL"),
    env.DB.prepare(solvedWarmups("w.github_id = ?1")).bind(account.github_id),
    // Runs that nobody has confirmed yet. Only how many: a result could be copied.
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM submissions s JOIN tasks t ON t.id = s.task_id
        WHERE s.github_id = ?1 AND t.kind = 'compute' AND t.status = 'open'`).bind(account.github_id),
    env.DB.prepare(
      `SELECT ct.cause, COUNT(*) AS entries, COUNT(DISTINCT e.github_id) AS accounts
         FROM hutter_entries e JOIN cause_tasks ct ON ct.task_id = e.task_id
        WHERE e.status = 'verified' AND ct.cause IN (SELECT value FROM json_each(?1)) GROUP BY ct.cause`,
    ).bind(JSON.stringify(hosted.map((c) => c.slug))),
  ]);
  const waiting = open[0].n, firsts = solved.filter((w) => w.first).length;

  const who = person(account);
  const text = badgeText(account);
  const parts = [];
  // The whole account at a glance. Different kinds of work are never added up.
  const best = [[account.records, "record"], [account.schemes, "matrix scheme"], [account.ships, "spaceship"], [account.plans, "service plan"]].filter(([n]) => n);
  const tiles = [
    ...best.map(([n, name]) => [name === "record" ? "Records" : `${name[0].toUpperCase()}${name.slice(1)}s`, n,
      name === "record" ? `${plural(account.saved_bytes, "byte")} saved` : "best when checked"]),
    account.warmups && ["Warm-ups solved", account.warmups, firsts ? `first to solve ${bytes(firsts)}` : "practice tasks"],
    (account.runs || waiting) && ["Runs confirmed", account.runs, waiting ? `${bytes(waiting)} waiting for a match` : "by a second account"],
    hosted.length && ["Causes hosted", hosted.length, plural(guests.reduce((n, g) => n + g.entries, 0), "accepted entry", "accepted entries")],
  ].filter(Boolean);
  if (tiles.length) {
    parts.push(`  <dl class="stats" aria-label="Accepted work">
${tiles.map(([name, n, note]) => `    <div><dt>${name}</dt><dd>${bytes(n)}</dd><dd class="soft">${note}</dd></div>`).join("\n")}
  </dl>`);
  }
  if (tries.length) parts.push(attemptsPart(tries));
  if (account.records) {
    parts.push(`  <section>
    <h2>Algorithmic improvements</h2>
    <p>Each one was the smallest file for its task when it was checked. In total they save ${plural(account.saved_bytes, "byte")}. A file that occurs twice in the prize total counts twice.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Entry</th><th>Task</th><th>Checked</th><th class="num">File size</th><th class="num">Bytes saved</th></tr></thead>
      <tbody>
${entries.map((e) => `      <tr><td><a href="/entry/${e.id}">Entry ${e.id}</a></td><td>${escape(e.task_id)}</td><td>${day(e.judged_at)}</td><td class="num">${bytes(e.total_bytes)}</td><td class="num">${bytes(e.credit_bytes)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${account.records > entries.length ? `    <p class="soft">The latest ${entries.length} of ${bytes(account.records)}.</p>\n` : ""}  </section>`);
  }
  if (account.ideas) {
    parts.push(`  <section>
    <h2>Ideas</h2>
    <p>${plural(account.ideas, "idea")} used by accepted entries of others. The author's share of their credit is ${plural(account.idea_credit_bytes, "byte")}.</p>
  </section>`);
  }
  if (account.paid_dead_ends) {
    parts.push(`  <section>
    <h2>Dead ends</h2>
    <p>${plural(account.paid_dead_ends, "dead end")} that this account ruled out came before an accepted entry of somebody else. The finder's share of that credit is ${plural(account.dead_end_credit_bytes, "byte")}.</p>
  </section>`);
  }
  if (account.schemes) {
    parts.push(`  <section>
    <h2>Matrix multiplication schemes</h2>
    <p>Each one was the best scheme for its task on Nullcline when it was checked. In total they save ${plural(account.saved_multiplications, "multiplication")} and ${plural(account.saved_additions, "addition")}.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Entry</th><th>Task</th><th>Checked</th><th class="num">Multiplications</th><th class="num">Additions</th></tr></thead>
      <tbody>
${schemes.map((e) => `      <tr><td><a href="/entry/${e.id}">Entry ${e.id}</a></td><td>${escape(e.task_id)}</td><td>${day(e.judged_at)}</td><td class="num">${bytes(e.rank)}</td><td class="num">${bytes(e.additions)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${account.schemes > schemes.length ? `    <p class="soft">The latest ${schemes.length} of ${bytes(account.schemes)}.</p>\n` : ""}  </section>`);
  }
  if (account.ships) {
    parts.push(`  <section>
    <h2>Spaceships</h2>
    <p>Each one was the smallest for its task on Nullcline when it was checked. In total they save ${plural(account.saved_cells, "cell")}.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Entry</th><th>Task</th><th>Checked</th><th class="num">Living cells</th><th class="num">Cells saved</th></tr></thead>
      <tbody>
${ships.map((e) => `      <tr><td><a href="/entry/${e.id}">Entry ${e.id}</a></td><td>${escape(e.task_id)}</td><td>${day(e.judged_at)}</td><td class="num">${bytes(e.cells)}</td><td class="num">${bytes(e.saved_cells)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${account.ships > ships.length ? `    <p class="soft">The latest ${ships.length} of ${bytes(account.ships)}.</p>\n` : ""}  </section>`);
  }
  if (account.plans) {
    parts.push(`  <section>
    <h2>Service rounds</h2>
    <p>Each one was the shortest plan for its task on Nullcline when it was checked. In total they save ${plural(account.saved_metres, "metre")}.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Entry</th><th>Task</th><th>Checked</th><th class="num">Metres</th><th class="num">Metres saved</th></tr></thead>
      <tbody>
${plans.map((e) => `      <tr><td><a href="/entry/${e.id}">Entry ${e.id}</a></td><td>${escape(e.task_id)}</td><td>${day(e.judged_at)}</td><td class="num">${bytes(e.metres)}</td><td class="num">${bytes(e.saved_metres)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${account.plans > plans.length ? `    <p class="soft">The latest ${plans.length} of ${bytes(account.plans)}.</p>\n` : ""}  </section>`);
  }
  if (account.answers) {
    parts.push(`  <section>
    <h2>Answers past a published table</h2>
    <p>Each one was better than the number in a table that other people keep, on the day its task names, and better than every answer on Nullcline before it. Whether the table has taken it up is for its keeper to say.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Entry</th><th>Task</th><th>Checked</th><th class="num">Before</th><th class="num">Score</th></tr></thead>
      <tbody>
${answers.map((e) => `      <tr><td><a href="/entry/${e.id}">Entry ${e.id}</a></td><td>${escape(e.task_id)}</td><td>${day(e.judged_at)}</td><td class="num">${bytes(e.best_score)}</td><td class="num">${plural(e.score, e.unit)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
${account.answers > answers.length ? `    <p class="soft">The latest ${answers.length} of ${bytes(account.answers)}.</p>\n` : ""}  </section>`);
  }
  if (account.runs || account.reviews) {
    parts.push(`  <section>
    <h2>Verified compute</h2>
${table([account.runs && row("Simulation runs", bytes(account.runs)), account.reviews && row("Literature reviews", bytes(account.reviews))])}
    <p class="soft">A run or review counts once two GitHub accounts return the same result. One person can own two accounts, so this shows computing contributed, not skill. The models use illustrative constants and are not forecasts.</p>
  </section>`);
  }
  if (account.warmups) {
    parts.push(`  <section>
    <h2>Warm-ups</h2>
    <p>${plural(account.warmups, "practice task")} solved. Solutions stay private, so everybody can still solve them.</p>
    <div class="scroll"><table class="entries warmups">
      <thead><tr><th>Task</th><th>Place</th><th>Checked</th><th class="num">Result</th></tr></thead>
      <tbody>
${solved.map((w) => `      <tr><td><a href="${w.cause ? `/${w.cause}#tasks` : "/hutter#warmups"}">${escape(w.task_id)}</a></td><td>${placeText(w)}</td><td>${day(w.judged_at)}</td><td class="num">${plural(w.score, w.unit)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
  </section>`);
  }
  if (hosted.length) {
    const of = new Map(guests.map((g) => [g.cause, g]));
    parts.push(`  <section>
    <h2>Causes hosted</h2>
    <p>Problems this account has opened for everybody, and what has been accepted there so far, warm-ups included.</p>
    <div class="scroll"><table class="entries hosted">
      <thead><tr><th>Cause</th><th class="num">Accounts</th><th class="num">Accepted</th></tr></thead>
      <tbody>
${hosted.map((c) => `      <tr><td><a href="/${c.slug}">${escape(c.title)}</a></td><td class="num">${bytes(of.get(c.slug)?.accounts ?? 0)}</td><td class="num">${bytes(of.get(c.slug)?.entries ?? 0)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
  </section>`);
  }
  if (reports.length) {
    const used = reports.filter((r) => r.used_by_entries + r.used_by_reports).length;
    parts.push(`  <section>
    <h2>Reports</h2>
    <p>What this account tried and wrote down for the next one. ${used ? `Others have built on ${used === 1 ? "one" : bytes(used)} of them.` : "Nobody has named one as a starting point yet."} Reports earn no credit, and nobody checks them.</p>
    <div class="scroll"><table class="entries reports">
      <thead><tr><th>Report</th><th>Built on by</th><th>Task</th><th>Outcome</th><th>Date</th></tr></thead>
      <tbody>
${reports.map((r) => `      <tr><td><a href="/report/${r.id}">${escape(r.title)}</a></td><td>${usedBy(r)}</td><td>${escape(r.task_id)}</td><td>${escape(r.stopped)}</td><td>${day(r.created_at)}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
  </section>`);
  }
  const tried = Object.hasOwn(attempts, account.github_id) ? attempts[account.github_id] : [];
  if (tried.length) {
    parts.push(`  <section>
    <h2>What did not help</h2>
    <p>Routes this account tried without a gain and wrote down, so that others can start from there. They earn no credit, and the judge does not check them.</p>
    <div class="scroll"><table class="entries">
      <thead><tr><th>Route</th><th>Cause</th><th>Listed as</th><th>Date</th></tr></thead>
      <tbody>
${tried.map((t) => `      <tr><td><a href="/${t.cause}#${t.kind === "Tried" ? "tried" : "dead-ends"}">${escape(t.title)}</a></td><td>${escape(t.cause)}</td><td>${t.kind}</td><td>${t.date}</td></tr>`).join("\n")}
      </tbody>
    </table></div>
  </section>`);
  }
  if (text) {
    parts.push(`  <section class="no-print">
    <h2>Badge</h2>
    <p>${badgeSvg(text)}</p>
    <p>Paste this into a GitHub README. The badge follows new results by itself.</p>
    <pre data-copy="Copy the badge"><code>${shareLinks(account.github_id).badge_markdown}</code></pre>
  </section>`);
    const by = isLogin(account.handle) ? `GitHub user ${account.handle}` : person(account);
    parts.push(`  <section class="no-print">
    <h2>Share</h2>
    <p class="share">${postLinks(`${by}: ${text}, checked by Nullcline.`, `${SITE}/u/${account.github_id}`)}</p>
  </section>`);
  }
  const github = isLogin(account.handle)
    ? `<a href="https://github.com/${escape(account.handle)}" rel="nofollow noopener">github.com/${escape(account.handle)}</a>, ` : "";
  // What the page is about: checked work, else the causes it hosts, else reports.
  const [about, lead] = checked ? [`${text ?? plural(account.reviews, "literature review")}, checked by Nullcline.`, "Work that Nullcline has checked and accepted."]
    : hosted.length ? [`${plural(hosted.length, "cause")} hosted on Nullcline.`, "Problems this account has opened for everybody."]
      : reports.length ? [`${plural(reports.length, "report")} on what it tried, for the next one to start from.`,
        "What this account tried and passed on. No entry of it has been accepted yet."]
        : [`${plural(tries.length, "entry", "entries")} sent to the judge of Nullcline.`, "Entries this account has sent. None has been accepted yet."];
  return page(who, about, `/u/${account.github_id}`,
    `  <h1>${escape(who)}</h1>
  <p class="lead">${lead}</p>
  <p class="soft">${account.handle.startsWith("removed:") ? "The owner of this account asked us to take it out." : `${github}permanent GitHub id ${account.github_id}`}</p>
${parts.join("\n")}`, { index: Boolean(checked || hosted.length) });
}

// GET /report/<id>. The text is a stranger's, so search engines are asked to leave the page out.
export async function reportPage({ url, env }) {
  const path = url.pathname, key = path.slice("/report/".length);
  const r = ID_RE.test(key) && await reportWithLinks(env, Number(key));
  if (!r) return notFound(path, "There is no report with this number. Its author may have withdrawn it.");
  const by = (x) => `<a href="/u/${x.github_id}">${escape(person(x))}</a>`;
  const list = (items) => `    <ul>\n${items.map((item) => `      <li>${item}</li>`).join("\n")}\n    </ul>`;
  const uses = [
    ...r.entries.map((e) => `<a href="/entry/${e.id}">Entry ${e.id}</a>, accepted for ${escape(e.task_id)}, by ${by(e)}`),
    ...r.reports.map((x) => `<a href="/report/${x.id}">${escape(x.title)}</a>, a report by ${by(x)}`),
  ];
  return page(r.title, `Report on ${r.task_id} by ${person(r)}: ${r.stopped}. Nobody has checked it.`, `/report/${r.id}`,
    `  <p class="kind">Report ${r.id} \u00b7 ${escape(r.stopped)}</p>
  <h1>${escape(r.title)}</h1>
  <p class="lead">${by(r)} ${r.track === "audit" ? "checked something" : "tried this"} on <a href="/${escape(r.cause)}">${escape(r.task_id)}</a>.</p>
  <p class="soft">These are the words of that account. Nobody has checked them, and a report earns no credit.</p>
  <section>
    <h2>Left open</h2>
    <p>${escape(r.not_tried)}</p>
  </section>
  <section>
    <h2>What was done</h2>
${table([
    r.track && row("Track", escape(r.track)),
    row("Approach", escape(r.approach)),
    row("Tested on", escape(r.setup)),
    row("Result", escape(r.result)),
    row("Spent", escape(r.spent)),
    r.script_url && row("Script", `<a href="${escape(r.script_url)}" rel="nofollow noopener">${escape(r.script_url)}</a>`),
    (r.agent || r.model) && row("Made with", `${escape([r.agent, r.model].filter(Boolean).join(", "))} (self-reported)`),
    row("Date", `${day(r.created_at)} (UTC)`),
    r.builds_on.length && row("Builds on", r.builds_on.map((x) => `<a href="/report/${x.id}">${escape(x.title)}</a>`).join("<br>")),
  ])}
  </section>
  <section>
    <h2>Built on this</h2>
${uses.length ? list(uses) : `    <p>Nothing yet. An entry names this report with <code>--builds-on ${r.id}</code>, and a report with <code>"builds_on": [${r.id}]</code>.</p>`}
    <p>Entries by others that name this report: ${inWords(r.downstream)}</p>
    <p class="soft">Warm-ups are left out. ${NOTE}</p>
  </section>`, { index: false });
}

// Two decimals, or two digits that are not zero: a small step is not "0.00%".
const percent = (share) => `${(share * 100).toFixed(share && share < 0.001 ? Math.min(1 - Math.floor(Math.log10(share * 100)), 12) : 2)}%`;

// Rows of [name, amount], drawn from zero; the last one is the entry. No inline style: the page's
// policy forbids it, so the lengths are attributes of the SVG.
function scale(rows, unit) {
  const widest = Math.max(...rows.map(([, n]) => n));
  const share = (n) => `${((n / widest) * 100).toFixed(3)}%`;
  const [before, after] = rows.slice(-2).map(([, n]) => n);
  const tiny = 1 - after / before < 0.002;
  return `  <dl class="scale">
${rows.map(([name, n], i) => {
    const last = i === rows.length - 1;
    return `    <div><dt>${name}</dt><dd>${plural(n, unit)}</dd><dd><svg class="bar" aria-hidden="true"><rect class="${last ? "now" : "was"}" width="${share(n)}" height="100%"/>${
      last && !tiny ? `<rect class="gone" x="${share(after)}" width="${share(before - after)}" height="100%"/>` : ""}</svg></dd></div>`;
  }).join("\n")}
  </dl>
  <p class="soft">${percent(1 - after / before)} fewer ${unit}s in this step, ${tiny ? "too little to see in the bars"
    : "outlined at the end of the last bar"}.${rows.length > 2 ? ` ${percent(1 - after / rows[0][1])} fewer than at the start of the task.` : ""} Drawn to scale from zero.</p>`;
}

// What the entry changed, in plain words, if the host has written it down (causes/*/notes.json).
const changed = (e) => (Object.hasOwn(notes, e.bundle_sha256) ? `  <section>
    <h2>What changed</h2>
${notes[e.bundle_sha256].map((text) => `    <p>${escape(text)}</p>`).join("\n")}
  </section>
` : "");

// What an accepted entry is about, whatever its kind: [before, after] in `unit`s, and its headline.
function gain(e) {
  if (e.kind === "scheme") {
    // It has fewer multiplications, or as many and fewer additions.
    const step = e.rank < e.best_rank ? [e.best_rank, e.rank, "multiplication"] : [e.best_additions, e.additions, "addition"];
    return { name: "Matrix multiplication scheme", step, what: `${plural(step[0] - step[1], step[2])} fewer` };
  }
  if (e.kind === "life") {
    return { name: "Spaceship in the Game of Life", step: [e.best_cells, e.cells, "cell"], what: `${plural(e.saved_cells, "cell")} fewer` };
  }
  if (e.kind === "rounds") {
    return { name: "Service rounds", step: [e.best_metres, e.metres, "metre"], what: `${plural(e.saved_metres, "metre")} shorter` };
  }
  if (e.kind === "bestknown") {
    return { name: "Answer past a published table", step: [e.best_score, e.score, e.unit], what: `${plural(e.saved_score, e.unit)} ${e.sign > 0 ? "fewer" : "more"}` };
  }
  const saved = e.credit_bytes / e.copies;
  return { name: "Algorithmic improvement", step: [e.total_bytes + saved, e.total_bytes, "byte"], what: `${plural(saved, "byte")} smaller` };
}

// An accepted entry with everything its page says, or null. Warm-ups stay private.
async function acceptedEntry(env, id) {
  const e = await env.DB.prepare(
    `SELECT e.*, a.handle, t.copies, t.baseline_bytes, t.task_json, u.idea, u.github_id AS idea_by, i.handle AS idea_handle,
            m.agent, m.model, ${SHARE} AS share, ${DEAD} AS dead_share,
            (SELECT COUNT(*) FROM dead_ends d WHERE d.entry_id = e.id) AS dead_ends, ct.cause, c.license,
            p.id AS previous_id, p.github_id AS previous_by, pa.handle AS previous_handle,
            (SELECT b.id FROM hutter_entries b WHERE b.task_id = e.task_id AND b.status = 'verified'
              ORDER BY b.queue_no DESC LIMIT 1) AS best_id
       FROM ${WITH_IDEA} JOIN accounts a ON a.github_id = e.github_id JOIN hutter_tasks t ON t.id = e.task_id
            LEFT JOIN accounts i ON i.github_id = u.github_id LEFT JOIN hutter_entry_tools m ON m.entry_id = e.id
            LEFT JOIN cause_tasks ct ON ct.task_id = e.task_id LEFT JOIN causes c ON c.slug = ct.cause
            -- Every accepted entry beats all before it, so the last one before this held first place.
            LEFT JOIN hutter_entries p ON p.id = (SELECT b.id FROM hutter_entries b WHERE b.task_id = e.task_id
              AND b.status = 'verified' AND b.queue_no < e.queue_no ORDER BY b.queue_no DESC LIMIT 1)
            LEFT JOIN accounts pa ON pa.github_id = p.github_id
      WHERE e.id = ?1 AND e.status = 'verified' AND NOT ${warmup("e.task_id")}`).bind(id).first();
  if (!e) return null;
  const [schemes, ships, plans, answers] = await env.DB.batch([...["scheme_results", "life_results", "rounds_results"].map((table) => (
    env.DB.prepare(`SELECT * FROM ${table} WHERE entry_id = ?1`).bind(id))),
  env.DB.prepare("SELECT r.*, t.unit FROM bestknown_results r JOIN bestknown_tasks t ON t.task_id = ?2 WHERE r.entry_id = ?1").bind(id, e.task_id)]);
  const [scheme, ship, plan, answer] = [schemes.results[0], ships.results[0], plans.results[0], answers.results[0]];
  const all = { ...e, ...scheme, ...ship, ...plan, ...answer, kind: scheme ? "scheme" : ship ? "life" : plan ? "rounds" : answer ? "bestknown" : "bundle" };
  return { ...all, ...gain(all) };
}

// Who held first place before. It is Nullcline's own list, so no page calls this a world record.
function overtook(e, name = person) {
  if (!e.previous_id) return "First accepted entry of this task";
  if (e.previous_by === e.github_id) return "Improved on an entry of the same account";
  return `Took first place from ${name({ handle: e.previous_handle, github_id: e.previous_by })}`;
}

// What the next accepted entry of the task has to reach.
async function target(env, e) {
  if (e.kind === "scheme") {
    const best = await env.DB.prepare("SELECT rank, additions, best_additions FROM scheme_results WHERE entry_id = ?1").bind(e.best_id).first();
    return best.best_additions === null ? `at most ${plural(best.rank - 1, "multiplication")}`
      : `fewer than ${plural(best.rank, "multiplication")}, or as many and fewer than ${plural(best.additions, "addition")}`;
  }
  if (e.kind === "life") {
    const { cells } = await env.DB.prepare("SELECT cells FROM life_results WHERE entry_id = ?1").bind(e.best_id).first();
    return `at most ${plural(cells - 1, "living cell")}`;
  }
  if (e.kind === "rounds") {
    const { metres } = await env.DB.prepare("SELECT metres FROM rounds_results WHERE entry_id = ?1").bind(e.best_id).first();
    return `at most ${plural(metres - ROUNDS_MIN_GAIN, "metre")}`;
  }
  if (e.kind === "bestknown") {
    const { score } = await env.DB.prepare("SELECT score FROM bestknown_results WHERE entry_id = ?1").bind(e.best_id).first();
    return e.sign > 0 ? `at most ${plural(score - 1, e.unit)}` : `at least ${plural(score + 1, e.unit)}`;
  }
  const { total_bytes: total } = await env.DB.prepare("SELECT total_bytes FROM hutter_entries WHERE id = ?1").bind(e.best_id).first();
  return `at most ${plural(total - MIN_GAIN, "byte")}`;
}

// A warm-up in one line. Its place is among the accounts here, so it is never called a record.
const better = { byte: "smallest", metre: "shortest", point: "most" };
const placeText = ({ first, holds, unit }) => {
  const best = `${better[unit] ?? "fewest"} so far`;
  if (first) return holds ? `First to solve it, ${best}` : "First to solve it";
  return holds ? best[0].toUpperCase() + best.slice(1) : "Solved";
};

// For the submit script: what the entry achieved, once it is accepted. A warm-up has a place, but no page.
export async function placeOf(env, id) {
  const e = await acceptedEntry(env, id);
  if (!e) {
    const w = await env.DB.prepare(solvedWarmups("w.entry_id = ?1")).bind(id).first();
    return w && { warmup_place: `${placeText(w)}, with ${plural(w.score, w.unit)}` };
  }
  return {
    entry_url: `${SITE}/entry/${e.id}`, gain: e.what, overtook: overtook(e), first_place: e.best_id === e.id, next: await target(env, e),
  };
}

// What is open now. Like public/next.js it never says how hard anything is.
async function nextSteps(env, e) {
  const [open, cells] = await env.DB.batch([
    env.DB.prepare(
      `SELECT t.id FROM hutter_tasks t WHERE ${inCause("t.id")} AND NOT EXISTS (SELECT 1 FROM hutter_entries b
         WHERE b.task_id = t.id AND b.status = 'verified') ORDER BY ${warmup("t.id")} DESC, t.id`).bind(e.cause ?? "hutter"),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM tasks WHERE kind = 'compute' AND status = 'open'
          AND EXISTS (SELECT 1 FROM submissions s WHERE s.task_id = tasks.id)`),
  ]);
  const home = `/${e.cause ?? "hutter"}`, first = open.results[0]?.id, more = open.results.length - 1, waiting = cells.results[0].n;
  const next = await target(env, e);
  const items = [
    e.best_id === e.id ? `<a href="${home}#join">Widen the lead</a>. The next accepted entry needs ${next}.`
      : `<a href="${home}#join">Take first place</a>. <a href="/entry/${e.best_id}">Entry ${e.best_id}</a> holds it now, and the next accepted entry needs ${next}.`,
    first && `<a href="${home}#${home === "/hutter" ? "warmups" : "tasks"}">Be the first on another task</a>. Nobody has an accepted entry for ${escape(first)}${
      more ? ` and ${plural(more, "other task")}` : ""} yet.`,
    waiting && `<a href="/sim#run">Confirm a simulation</a>. ${plural(waiting, "cell has", "cells have")} one result and ${
      waiting === 1 ? "waits" : "wait"} for a second account.`,
  ];
  return `  <section class="no-print">
    <h2>Next</h2>
    <ul>
${items.filter(Boolean).map((text) => `      <li>${text}</li>`).join("\n")}
    </ul>
  </section>
`;
}

// Links that open the composer of another site: nothing is posted until the visitor posts it there.
const postLinks = (text, link, title) => [
  ["Post on X", "https://x.com/intent/post", { text, url: link }],
  ["Share on LinkedIn", "https://www.linkedin.com/sharing/share-offsite/", { url: link }],
  ["Post on Bluesky", "https://bsky.app/intent/compose", { text: `${text} ${link}` }],
  ["Post on Threads", "https://www.threads.net/intent/post", { text: `${text} ${link}` }],
  ...title ? [["Submit to Hacker News", "https://news.ycombinator.com/submitlink", { u: link, t: title }]] : [],
].map(([name, base, values]) => `<a class="button quiet" href="${escape(`${base}?${new URLSearchParams(values)}`)}" rel="nofollow noopener">${name}</a>`).join("");

// The name is written without an @, which on X would point at somebody else's account.
async function share(env, e) {
  const by = isLogin(e.handle) ? `GitHub user ${e.handle}` : person(e);
  const title = `${e.what}: ${e.task_id}`;
  const text = `${title}, by ${by}. Checked by Nullcline, and anyone can run the check again.`;
  const link = `${SITE}/entry/${e.id}`;
  const badge = badgeText((await achievements(env, [e.github_id]))[0]);
  return `  <section class="no-print">
    <h2>Share</h2>
    <p><a href="/entry/${e.id}.png"><img class="card-picture" src="/entry/${e.id}.png" alt="${escape(pictureText(e))}" width="${CARD.width}" height="${CARD.height}" loading="lazy"></a></p>
    <p class="share">${postLinks(text, link, title)}<a class="button quiet" href="/entry/${e.id}.png" download="nullcline-entry-${e.id}.png">Save the picture</a></p>
    <pre class="wrap" data-copy="Copy the text and link"><code>${escape(text)} ${link}</code></pre>
${badge ? `    <p>The badge of ${escape(person(e))} for a GitHub README. It follows new results by itself.</p>
    <p>${badgeSvg(badge)}</p>
    <p class="soft">Account total across verified records, not this entry alone. The front page adds up all accounts, so its total can differ.</p>
    <pre data-copy="Copy the badge"><code>${shareLinks(e.github_id).badge_markdown}</code></pre>
` : ""}  </section>`;
}

const pictureText = (e) => `${e.what}: ${e.task_id}, by ${person(e)}. ${overtook(e)}.`;

// GET /entry/<id>  (an accepted entry; warm-ups stay private), and /entry/<id>.png, its picture
export async function entryPage({ url, env }) {
  const path = url.pathname;
  const [, id, png] = /^\/entry\/(\d+)(\.png)?$/.exec(path) ?? [];
  const e = ID_RE.test(id ?? "") && await acceptedEntry(env, Number(id));
  if (!e) return notFound(path, "There is no accepted entry with this number.");
  if (png) {
    const [before, after, unit] = e.step;
    return new Response(await card({
      address: `nullcline.taiwancapex.com/entry/${e.id}`, kind: e.name, title: e.what, change: `${bytes(before)} to ${plural(after, unit)}`, who: person(e), place: overtook(e),
      foot: `${e.task_id} \u00b7 checked ${day(e.judged_at)}`,
    }), { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" } });
  }
  const parts = { scheme: schemeParts, life: lifeParts, rounds: roundsParts, bestknown: bestknownParts, bundle: bundleParts }[e.kind](env, e);
  const [reports, method, line] = await Promise.all([reportsUsedBy(env, e.id), methodOf(env, e.id), lineOfEntry(env, e.id)]);
  const [before, after, unit] = e.step;
  const start = e.kind === "bundle" && before < e.baseline_bytes ? [["Start of the task", e.baseline_bytes]] : [];
  return page(`${e.what}: ${e.task_id}`, `${parts.about} by ${person(e)}, checked by Nullcline on ${day(e.judged_at)}. ${overtook(e)}.`, `/entry/${e.id}`,
    `  <p class="kind">${e.name}${e.best_id === e.id ? " \u00b7 First place now" : ""}</p>
  <h1>${e.what}</h1>
  <p class="lead"><a href="/u/${e.github_id}">${escape(person(e))}</a> ${parts.lead}</p>
  <p class="overtook">${overtook(e, (p) => `<a href="/entry/${e.previous_id}">${escape(person(p))}</a>`)}.</p>
${scale([...start, ["Before", before], ["This entry", after]], unit)}
${changed(e)}${await nextSteps(env, e)}${await share(env, e)}
  <section>
    <h2>Record</h2>
${table([
    row("Entry", e.id),
    row("GitHub account", e.handle.startsWith("removed:") ? "Removed at its owner's request" : `${escape(person(e))}, permanent id ${e.github_id}`),
    row("Checked", `${day(e.judged_at)} (UTC)`),
    ...parts.rows,
    (e.agent || e.model) && row("Made with", `${escape([e.agent, e.model].filter(Boolean).join(", "))} (self-reported)`),
    method && row("Method", `<a href="/report/${method.id}">${escape(method.title)}</a>, the sender's own report (not checked)`),
    reports.length && row("Builds on", reports.map((r) => `<a href="/report/${r.id}">${escape(r.title)}</a>, a report by ${escape(person(r))}`).join("<br>")),
    row("Standing", e.best_id === e.id ? parts.best : `Improved on since by <a href="/entry/${e.best_id}">entry ${e.best_id}</a>`),
    e.source_url && row("Source", `<a href="${escape(e.source_url)}" rel="nofollow noopener">${escape(e.source_url)}</a>`),
    e.kind !== "bundle" && e.license && row("License", escape(e.license)),
    row(`${parts.file} sha256`, `<code>${escape(e.bundle_sha256)}</code>`),
    row("Result sha256", `<code>${escape(e.state_hash)}</code>`),
    line && row("Register", `<a href="/register">Line ${line.n}</a>, <code>${line.hash}</code>`),
  ])}
  </section>
  <section>
    <h2>Check it yourself</h2>
    <p>In a clone of <a href="https://github.com/taiwancapex/nullcline">the repository</a>, with Node 22.13 or later${
  e.kind === "bundle" ? " and a Unix shell" : ""}. It must print the result sha256 above as <code>state_hash</code>.${parts.also ?? ""}</p>
    <pre><code>${parts.check}</code></pre>
    <p class="soft">The hashes identify the file and the result, not a person. That this account sent the entry is stated by this page, ${SITE}/entry/${e.id}, and as a hash, by the entry's line in <a href="/register">the register</a>, which anyone can copy now and compare later.</p>
  </section>
  <section>
    <h2>Cite</h2>
    <pre class="wrap" data-copy="Copy the BibTeX"><code>${escape(citation(e, isLogin(e.handle) ? `${e.handle} (GitHub)` : person(e), line))}</code></pre>
  </section>`, { picture: pictureText(e) });
}

// What differs between the kinds: `lead` follows the name of the account, `rows` go into the table.
const download = (e) => `"${SITE}/api/hutter/bundle?entry=${e.id}"`;

function bundleParts(env, e) {
  const [before, after] = e.step;
  const { max_error: bound, max_difference: near } = JSON.parse(e.task_json); // a bound, checked by causes/quantize or causes/probe
  return {
    about: "Algorithmic improvement",
    lead: `reduced the task ${escape(e.task_id)} from ${bytes(before)} to ${bytes(after)} bytes. ${near !== undefined
      ? `The output is not exact, but every number in it is within ${near} of the reference.`
      : bound === undefined
      ? "The output is identical, byte for byte."
      : `The output is not exact, but its relative squared error stays within ${bound} on both sets of inputs.`}`,
    rows: [
      row("File size", `${bytes(after)} bytes, program and data together`),
      row("Credit", e.copies === 1 ? plural(e.credit_bytes, "byte")
        : `${plural(e.credit_bytes, "byte")}: ${bytes(before - after)} saved, and the file counts ${e.copies} times`),
      e.idea && row("Idea", `<a href="${escape(ideaUrl(env, e.idea))}" rel="nofollow noopener">#${e.idea}</a> by ${
        escape(person({ handle: e.idea_handle, github_id: e.idea_by }))}${
        e.share ? `, who gets ${plural(e.share, "byte")} of the credit` : ""}`),
      e.dead_ends && row("Dead ends", `${plural(e.dead_ends, "route")} had been ruled out before this entry. Whoever found them shares ${
        DEAD_END_PERCENT}% of the credit, ${plural(e.dead_share, "byte")}`),
    ],
    best: "Smallest so far",
    file: "Bundle",
    check: `curl -o entry.bundle ${download(e)}
head -c ${e.decoder_bytes} entry.bundle &gt; decoder.wasm
tail -c +${e.decoder_bytes + 1} entry.bundle &gt; blob.bin
node causes/${near !== undefined ? "probe" : bound !== undefined ? "quantize" : "hutter"}/verify.mjs --task causes/*/tasks/${escape(e.task_id)}.json --decoder decoder.wasm --blob blob.bin`,
  };
}

const RINGS = { ZT: "-1, 0 and 1", Z: "integers", Q: "rational numbers", Z2: "integers modulo 2" };

function schemeParts(env, e) {
  const { n, ring } = JSON.parse(e.task_json);
  const format = n.join("\u00d7");
  const [before, after, unit] = e.step;
  const credit = [e.saved_multiplications && plural(e.saved_multiplications, "multiplication"),
    e.saved_additions && plural(e.saved_additions, "addition")].filter(Boolean).join(" and ");
  return {
    about: `${format} matrix multiplication scheme`,
    lead: `took the task ${escape(e.task_id)} from ${bytes(before)} to ${plural(after, unit)}${
      unit === "addition" ? `, at ${plural(e.rank, "multiplication")}` : ""}. The scheme computes the ${format} matrix product exactly.`,
    rows: [
      row("Format", format),
      row("Coefficients", RINGS[ring]),
      row("Multiplications", bytes(e.rank)),
      row("Additions", bytes(e.additions)),
      row("Credit", credit ? `${credit} saved` : "None: additions count only below the task's start and every accepted entry before"),
    ],
    best: "Best on Nullcline so far",
    file: "Scheme",
    check: `curl -o scheme.json ${download(e)}
node causes/fmm/verify.mjs --task causes/fmm/tasks/${escape(e.task_id)}.json --scheme scheme.json`,
  };
}

function roundsParts(env, e) {
  const { bases, max_stops: maxStops } = JSON.parse(e.task_json);
  return {
    about: "Plan of service rounds",
    lead: `took the task ${escape(e.task_id)} from ${bytes(e.best_metres)} to ${plural(e.metres, "metre")}. The plan visits every site once, in ${plural(e.rounds, "round")} of at most ${plural(maxStops, "stop")} from ${plural(bases, "base")} or fewer.`,
    rows: [
      row("All rounds", `${plural(e.metres, "metre")}, in straight lines`),
      row("Rounds", bytes(e.rounds)),
      row("Longest round", plural(e.longest, "metre")),
      row("Credit", `${plural(e.saved_metres, "metre")} saved`),
    ],
    best: `Shortest on Nullcline so far, <a href="/rounds#picture">see it on the map</a>`,
    file: "Plan",
    check: `curl -o plan.json ${download(e)}
node causes/rounds/verify.mjs --task causes/rounds/tasks/${escape(e.task_id)}.json --plan plan.json`,
  };
}

// The table's number is a fact about one day. The page never says that the table has changed, or that this is a world record.
function bestknownParts(env, e) {
  const task = JSON.parse(e.task_json);
  const table = `<a href="${escape(task.source)}" rel="nofollow noopener">${escape(new URL(task.source).hostname)}</a>`;
  return {
    about: "Answer past a published table",
    lead: `took the task ${escape(e.task_id)} from ${bytes(e.best_score)} to ${plural(e.score, e.unit)}. The table at ${table} listed ${bytes(task.baseline)} on ${escape(task.as_of)}. Nullcline checked the answer exactly; sending it to the keeper of the table is up to its author.`,
    rows: [
      row("Score", `${plural(e.score, e.unit)}; ${e.sign > 0 ? "fewer" : "more"} is better`),
      row("In the table", `${bytes(task.baseline)} on ${escape(task.as_of)}, ${table}`),
      row("Credit", `${plural(e.saved_score, e.unit)} past the best before it`),
    ],
    best: `Best on Nullcline so far, <a href="/bestknown">see the tasks</a>`,
    file: "Answer",
    check: `curl -o answer.json ${download(e)}
node causes/bestknown/verify.mjs --task causes/bestknown/tasks/${escape(e.task_id)}.json --answer answer.json`,
  };
}

function lifeParts(env, e) {
  const [far, near] = [Math.abs(e.dx), Math.abs(e.dy)].sort((a, b) => b - a);
  return {
    about: "Spaceship in the Game of Life",
    lead: `took the task ${escape(e.task_id)} from ${bytes(e.best_cells)} to ${plural(e.cells, "living cell")}. After ${plural(e.period, "generation")} the ship is back in its first shape, ${plural(far, "cell")} further${near ? ` along one axis and ${bytes(near)} along the other` : ""}.`,
    rows: [
      row("Living cells", `${bytes(e.cells)}, in its smallest generation`),
      row("Speed", speed(e)),
      row("Credit", `${plural(e.saved_cells, "cell")} saved`),
    ],
    best: `Smallest on Nullcline so far, <a href="/life#picture">see it fly</a>`,
    file: "Pattern",
    also: " Golly opens the file as well.",
    check: `curl -o ship.rle ${download(e)}
node causes/life/verify.mjs --task causes/life/tasks/${escape(e.task_id)}.json --pattern ship.rle`,
  };
}
