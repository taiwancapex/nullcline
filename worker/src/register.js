// The register: one line for every accepted entry of a main task, in the order of the verdicts. Each line holds the
// sha256 of the line before it, so a changed, removed or inserted line breaks every later hash. Lines are only ever added.
//
// A line that lasts must not hold a person for good. It names the sender as a hash with a random key; the key and the
// account's number are served next to the line, and can be taken away without touching it (worker/forget_account.mjs).
//
// `line` is stored and served as the exact text that was hashed, so that nobody has to guess how to write it again.
// cli/register.mjs checks all of this without trusting the Desk.

import { HttpError, nowSeconds, sha256Hex } from "./http.js";
import { SITE, day, escape, page, plural } from "./records.js";

const START = "0".repeat(64); // `prev` of line 1
const PAGE = 500; // lines per request
const LISTED = 100; // lines on the page
const BATCH = 20; // lines per run, within D1's limits. The next run goes on

// Keys in alphabetical order. A new key would need a new `v`; an existing line never changes.
const lineOf = (e, n, prev, now, sender) => JSON.stringify({
  bundle_sha256: e.bundle_sha256, decoder_bytes: e.decoder_bytes, entry_id: e.id, judged_at: e.judged_at, n, prev,
  recorded_at: now, result_sha256: e.state_hash, sender, task_id: e.task_id, task_sha256: e.task_sha256, v: 1,
});

const newest = (env) => env.DB.prepare("SELECT n, hash FROM register ORDER BY n DESC LIMIT 1");

// Adds what is missing and returns the newest line as {n, hash}, or null. Never throws: a verdict must not
// depend on it, and the next run of the clock adds what this one could not.
export async function record(env) {
  try {
    const [last, missing] = await env.DB.batch([
      newest(env),
      env.DB.prepare(
        `SELECT e.id, e.github_id, e.task_id, e.bundle_sha256, e.decoder_bytes, e.state_hash, e.judged_at, t.task_sha256
           FROM hutter_entries e JOIN hutter_tasks t ON t.id = e.task_id
          WHERE e.status = 'verified' AND substr(e.task_id, 1, 7) <> 'warmup-'
            AND NOT EXISTS (SELECT 1 FROM register r WHERE r.entry_id = e.id)
          ORDER BY e.judged_at, e.queue_no LIMIT ${BATCH}`),
    ]);
    let { n, hash } = last.results[0] ?? { n: 0, hash: START };
    const now = nowSeconds(), rows = [];
    for (const e of missing.results) {
      const key = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const line = lineOf(e, ++n, hash, now, await sha256Hex(`${key}:${e.github_id}`));
      hash = await sha256Hex(line);
      rows.push(env.DB.prepare("INSERT INTO register (n, entry_id, line, hash) VALUES (?1, ?2, ?3, ?4)").bind(n, e.id, line, hash),
        env.DB.prepare("INSERT INTO register_keys (n, key) VALUES (?1, ?2)").bind(n, key));
    }
    // One transaction. If another run was faster, its `n` is taken, so nothing of this one stays.
    if (rows.length) await env.DB.batch(rows);
    return n ? { n, hash } : null;
  } catch (err) {
    console.error(JSON.stringify({ register: "failed", error: String(err?.message ?? err) }));
    return null;
  }
}

// The line of one entry, for its page. Null until it is recorded.
export const lineOfEntry = (env, id) => env.DB.prepare("SELECT n, hash FROM register WHERE entry_id = ?1").bind(id).first();

// GET /api/register?from=  (1, 501, 1001 and so on)
export async function apiRegister({ url, env }) {
  const text = url.searchParams.get("from") ?? "1", from = Number(text);
  if (!/^[1-9]\d{0,8}$/.test(text) || (from - 1) % PAGE) throw new HttpError(400, "bad_from", "from must be 1, 501, 1001 and so on");
  const [head, lines] = await env.DB.batch([
    newest(env),
    env.DB.prepare(
      `SELECT r.line, r.hash, k.key, CASE WHEN k.key IS NOT NULL THEN e.github_id END AS github_id
         FROM register r JOIN hutter_entries e ON e.id = r.entry_id LEFT JOIN register_keys k ON k.n = r.n
        WHERE r.n >= ?1 AND r.n < ?2 ORDER BY r.n`).bind(from, from + PAGE),
  ]);
  return { head: head.results[0] ?? null, page_size: PAGE, lines: lines.results };
}

// GET /register
export async function registerPage({ env }) {
  const head = await newest(env).first();
  const { results } = await env.DB.prepare(`SELECT line, hash FROM register ORDER BY n DESC LIMIT ${LISTED}`).all();
  const lines = results.map((r) => ({ ...JSON.parse(r.line), hash: r.hash }));
  const about = "Every accepted entry on Nullcline as one line in a chain of sha256 hashes. Copy it, and you can tell later whether anything in it was changed.";
  return page("The register of accepted entries", about, "/register", `  <h1>The register</h1>
  <p class="lead">Every accepted entry for a main task is one line here. Each line holds the hash of the line before it, so nobody, including us, can change, remove or insert one without changing every hash after it.</p>
  <section>
    <h2>Newest line</h2>
${head ? `    <p>Line ${head.n}, sha256:</p>
    <pre class="wrap" data-copy="Copy the hash"><code>${head.hash}</code></pre>` : "    <p>No line yet. The first accepted entry starts the register.</p>"}
  </section>
  <section>
    <h2>Check it yourself</h2>
    <p>In a clone of <a href="https://github.com/taiwancapex/nullcline">the repository</a>, with Node 22.13 or later. The first command checks the chain and keeps a copy. Run it again on any later day, and it also compares the register with your copy. The second downloads one accepted file and runs its check again on your computer.</p>
    <pre data-copy="Copy the commands"><code>node cli/register.mjs --keep register.json
node cli/register.mjs --entry ${lines[0]?.entry_id ?? 1}</code></pre>
    <p>The lines are public as JSON at <a href="/api/register">/api/register</a>.</p>
  </section>
  <section>
    <h2>What it shows, and what it does not</h2>
    <ul>
      <li>The hashes alone do not show when a line was written. A copy that somebody else kept does: whatever is in your copy has to be in the register for good.</li>
      <li>After it accepts an entry, the judge also prints the newest line in <a href="https://github.com/taiwancapex/nullcline/actions/workflows/judge.yml">its public log on GitHub</a>, a place where we can delete a log but not rewrite one. GitHub itself deletes old logs after a while.</li>
      <li>Time stamp authorities outside Nullcline can sign the newest line. Each reply that was kept is in <code>worker/public/register-stamps</code> of the repository, and <code>node cli/register_stamp.mjs --check</code> checks them with openssl: that line and every line before it existed at the time the reply names. Lines after the newest stamped one have no such proof yet.</li>
      <li>Entries accepted before the register began were added on its first day. Their lines have a <code>recorded_at</code> much later than <code>judged_at</code>.</li>
      <li>A line names its sender as a hash of a random key and the account's GitHub number. We publish both next to the line. If somebody asks us to take their account out, we delete the key, and the chain stays whole.</li>
      <li>It lists what Nullcline accepted. It does not say that an entry is a world record.</li>
    </ul>
  </section>
${lines.length ? `  <section>
    <h2>Lines</h2>
    <div class="scroll"><table class="entries">
      <thead><tr><th class="num">Line</th><th>Entry</th><th>Task</th><th>Checked</th><th>sha256 of the line</th></tr></thead>
      <tbody>
${lines.map((l) => `      <tr><td class="num">${l.n}</td><td><a href="/entry/${l.entry_id}">Entry ${l.entry_id}</a></td><td>${escape(l.task_id)}</td><td>${day(l.judged_at)}</td><td><code title="${l.hash}">${l.hash.slice(0, 16)}</code></td></tr>`).join("\n")}
      </tbody>
    </table></div>
${head.n > lines.length ? `    <p class="soft">The latest ${lines.length} of ${plural(head.n, "line")}.</p>\n` : ""}  </section>` : ""}`);
}

// For papers and posts. The hash names the exact file, whatever happens to this site.
export function citation(e, who, line) {
  const tex = (text) => String(text).replace(/[{}$&#_%]/g, "\\$&");
  return `@misc{nullcline-entry-${e.id},
  author       = {{${tex(who)}}},
  title        = {${tex(`${e.what}: ${e.task_id}`)}},
  year         = {${day(e.judged_at).slice(0, 4)}},
  howpublished = {Nullcline, entry ${e.id}},
  url          = {${SITE}/entry/${e.id}},
  note         = {Checked ${day(e.judged_at)}. File sha256 ${e.bundle_sha256}${line ? `. Register line ${line.n}, sha256 ${line.hash}` : ""}}
}`;
}
