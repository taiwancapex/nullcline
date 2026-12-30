// Hutter cause and hosted causes: uploads, the judge's queue and the public results.
// Schemes (schemes.js), spaceships (life.js), service rounds (rounds.js) and answers to other people's
// record tables (bestknown.js) use the same uploads, limits and queue, and are scored apart.
//
// Workers cannot compile uploaded WebAssembly, so nothing is trusted here until
// the judge (causes/hutter/judge.mjs) has run the bundle through verify.mjs.

import { LOGIN_RE, saveAccount } from "./auth.js";
import { HttpError, isObject, json, nowSeconds, readJsonBody, sha256Hex } from "./http.js";
import { placeOf, publishEntryBadges, shareLinks } from "./records.js";
import { record } from "./register.js";
import { methodReport, namedReports, publishReportsOf, saveEntryUses } from "./reports.js";
import { bestknownOf, bestknownSummary, bestknownVerdict, describesBestknown, maxBestknownBytes } from "./bestknown.js";
import { describesLife, lifeOf, lifeSummary, lifeVerdict, maxLifeBytes } from "./life.js";
import { describesRounds, maxRoundsBytes, roundsOf, roundsSummary, roundsVerdict } from "./rounds.js";
import { describesScheme, maxSchemeBytes, schemeOf, schemeSummary, schemeVerdict } from "./schemes.js";

const VERIFIER_VERSION = "hutter-l1/1";
const BOUNDED_VERSION = "bounded/1"; // causes/quantize/verify.mjs, for tasks with a max_error
const NEAR_VERSION = "near/1"; // causes/probe/verify.mjs, for tasks with a max_difference
const MAX_OPEN_PER_ACCOUNT = 3;
const MAX_PER_DAY = 20;
const MAX_TRIES_PER_DAY = 60; // with failed uploads, which MAX_PER_DAY leaves out; each can cost a request to GitHub
const MAX_TIMEOUTS_PER_DAY = 2; // each one costs the judge the full time limit, and a judge_error up to three jobs
const MAX_JUDGE_ATTEMPTS = 3; // then the entry is set aside, so that it cannot hold up the queue
const MAX_DECODER_BYTES = 1024 * 1024; // compiling a module costs far more memory than its size; data fits in the blob
export const MIN_GAIN = 64; // bytes, so one saving cannot be split into many entries
const IDEA_SHARE = 25; // percent of an entry's credit that goes to the author of the idea it uses
const GHOST = 10137; // the account GitHub shows as the author when the real one was deleted
const WAKE_SECONDS = 60; // at most one request to start the judge in this time
const IDLE_SECONDS = 30 * 60; // with an empty queue the judge still runs this often; the page warns after an hour
const UPLOAD_SECONDS = 15 * 60; // an upload still unfinished after this is dead
const KEEP_BROKEN_SECONDS = 7 * 86400; // a judge_error may be the judge's fault: DEPLOY.md says how to queue it again
const HASH_RE = /^[0-9a-f]{64}$/;
const COUNT_RE = /^[1-9]\d{0,9}$/;
const MAX_TOKENS = 1e10; // also in schema.sql and cli/hutter_submit.py
export const TOOL_RE = /^[A-Za-z0-9][A-Za-z0-9 ._:+\/()-]{0,39}$/; // also in cli/hutter_submit.py

const objectKey = (id) => `hutter/${id}`;

// Warm-ups are tasks for newcomers. Everyone can solve one: an account only competes
// with its own best, earns no byte credit, and its solution is never published.
const isWarmup = (id) => id.startsWith("warmup-");
export const warmup = (column) => `(substr(${column}, 1, 7) = 'warmup-')`;

// The total to beat: the smallest verified one, or the baseline. `account` is SQL.
const best = (account) => `COALESCE((SELECT MIN(b.total_bytes) FROM hutter_entries b
  WHERE b.task_id = t.id AND b.status = 'verified'
    AND (NOT ${warmup("t.id")} OR b.github_id = ${account})), t.baseline_bytes)`;
export const NEXT_PENDING = `(SELECT id FROM hutter_entries WHERE status = 'pending'
  ORDER BY queue_no LIMIT 1)`;

// A task belongs to the cause that cause_tasks names, and to Hutter otherwise.
export const inCause = (column) =>
  `COALESCE((SELECT ct.cause FROM cause_tasks ct WHERE ct.task_id = ${column}), 'hutter') = ?1`;

// The idea author's part of an entry's credit, rounded down; the submitter keeps the rest.
// Needs `hutter_entries e LEFT JOIN hutter_idea_uses u`.
export const SHARE = "COALESCE(e.credit_bytes * u.share_percent / 100, 0)";
// What an entry gave to the finders of dead ends, in bytes. Needs `hutter_entries e`.
export const DEAD_END_PERCENT = 5;
export const DEAD = "COALESCE((SELECT SUM(d.bytes) FROM dead_ends d WHERE d.entry_id = e.id), 0)";
// Pays the open dead ends of an entry's cause, in the transaction that accepts it: those of an earlier day
// that somebody else found. Each is paid once, so a later record owes them nothing. The time must be
// the verdict's own, or an entry accepted long ago could be made to pay.
const payDeadEnds = (env, id, now) => [env.DB.prepare(
  `UPDATE dead_ends SET entry_id = s.entry_id, bytes = s.bytes
     FROM (SELECT e.id AS entry_id, d.id AS dead_end, e.credit_bytes * ${DEAD_END_PERCENT} / 100 / COUNT(*) OVER () AS bytes
             FROM hutter_entries e JOIN dead_ends d
               ON d.cause = COALESCE((SELECT ct.cause FROM cause_tasks ct WHERE ct.task_id = e.task_id), 'hutter')
              AND d.entry_id IS NULL AND d.github_id <> e.github_id
              AND d.day < strftime('%Y-%m-%d', e.judged_at, 'unixepoch')
              AND d.seeded_at < e.created_at -- the note's date is only what the note says
            WHERE e.id = ?1 AND e.status = 'verified' AND e.credit_bytes > 0 AND e.judged_at = ?2) AS s
    WHERE dead_ends.id = s.dead_end AND dead_ends.entry_id IS NULL AND s.bytes > 0`).bind(id, now),
  // Boards and record pages find people in accounts, as they do for the author of an idea. As in saveAccount,
  // whoever held the login before gets a placeholder: without a row the finder's share would be on no board.
  env.DB.prepare(
    `UPDATE accounts SET handle = 'renamed:' || github_id
      WHERE EXISTS (SELECT 1 FROM dead_ends d WHERE d.entry_id = ?1 AND lower(d.handle) = accounts.handle
                       AND d.github_id <> accounts.github_id)`).bind(id),
  env.DB.prepare(
    `INSERT INTO accounts (github_id, handle, created_at)
     SELECT github_id, lower(MIN(handle)), ?2 FROM dead_ends WHERE entry_id = ?1 GROUP BY github_id
         ON CONFLICT (github_id) DO NOTHING`).bind(id, now)];
export const WITH_IDEA = "hutter_entries e LEFT JOIN hutter_idea_uses u ON u.entry_id = e.id";
export const ideaUrl = (env, idea) => (idea ? `${env.GITHUB_WEB_URL}/${env.JUDGE_REPO}/issues/${idea}` : null);

// What the entries of a task are. Everything but a bundle is one file with a score of its own.
const kindOf = (column) => `CASE WHEN EXISTS (SELECT 1 FROM scheme_tasks s WHERE s.task_id = ${column}) THEN 'scheme'
  WHEN EXISTS (SELECT 1 FROM life_tasks l WHERE l.task_id = ${column}) THEN 'life'
  WHEN EXISTS (SELECT 1 FROM rounds_tasks r WHERE r.task_id = ${column}) THEN 'rounds'
  WHEN EXISTS (SELECT 1 FROM bestknown_tasks k WHERE k.task_id = ${column}) THEN 'bestknown' ELSE 'bundle' END`;
const SCORED = {
  scheme: { noun: "scheme", maxBytes: maxSchemeBytes, describes: describesScheme, verdict: schemeVerdict, summary: schemeSummary,
    file: (id) => `scheme-${id}.json` },
  life: { noun: "pattern", maxBytes: maxLifeBytes, describes: describesLife, verdict: lifeVerdict, summary: lifeSummary,
    file: (id) => `ship-${id}.rle` },
  rounds: { noun: "plan", maxBytes: maxRoundsBytes, describes: describesRounds, verdict: roundsVerdict, summary: roundsSummary,
    file: (id) => `plan-${id}.json` },
  bestknown: { noun: "answer", maxBytes: maxBestknownBytes, describes: describesBestknown, verdict: bestknownVerdict, summary: bestknownSummary,
    file: (id) => `answer-${id}.json` },
};

function count(raw, name) {
  if (!COUNT_RE.test(raw ?? "")) throw new HttpError(400, "bad_request", `${name} must be a positive integer`);
  return Number(raw);
}

function parseSourceUrl(raw, optional) {
  if (optional && !raw) return "";
  let url;
  try {
    url = new URL(raw ?? "");
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href.length > 300) {
    throw new HttpError(400, "bad_source_url", "source_url must be an https link to the decoder's source");
  }
  return url.href;
}

// The name of an agent or a model, as the submitter states it.
function toolName(query, name) {
  const value = query.get(name)?.trim() || null;
  if (value && !TOOL_RE.test(value)) {
    throw new HttpError(400, "bad_tool", `${name} takes up to 40 letters, digits, spaces and . _ : + / ( ) -`);
  }
  return value;
}

// Tokens spent on the entry, as the submitter states them. 0 is a valid report.
function tokenCount(query) {
  const raw = query.get("tokens")?.trim() || null;
  if (raw === null) return null;
  if (!/^\d{1,11}$/.test(raw) || Number(raw) > MAX_TOKENS) {
    throw new HttpError(400, "bad_tokens", `tokens must be a whole number from 0 to ${MAX_TOKENS}`);
  }
  return Number(raw);
}

// The author of an idea, as {id, handle}. An idea is an issue of the project titled
// "idea: ...". GitHub names its author, so nobody can claim the idea of somebody else.
async function ideaAuthor(env, idea) {
  const ask = (token) => fetch(`${env.GITHUB_API_URL}/repos/${env.JUDGE_REPO}/issues/${idea}`, {
    redirect: "manual", // the token stays with this host
    signal: AbortSignal.timeout(10_000),
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "nullcline-desk",
      ...(token && { authorization: `Bearer ${token}` }),
    },
  });
  let status, issue;
  try {
    let res = await ask(env.GITHUB_ACTIONS_TOKEN);
    if (env.GITHUB_ACTIONS_TOKEN && (res.status === 401 || res.status === 403)) {
      await res.body?.cancel();
      res = await ask(); // public issues need no token, and this one may have expired
    }
    status = res.status;
    if (res.ok) issue = await res.json();
    else await res.body?.cancel();
    if (!res.ok && status !== 404 && status !== 410) throw new Error(`status ${status}`);
  } catch (err) {
    console.error(JSON.stringify({ hutter_idea: idea, error: String(err) }));
    throw new HttpError(502, "github_error", "GitHub could not confirm the idea; try again");
  }
  const id = issue?.user?.id, handle = String(issue?.user?.login ?? "").toLowerCase();
  if (issue?.number !== idea || issue.pull_request || !/^\s*idea:/i.test(String(issue.title))
      || issue.user?.type !== "User" || id === GHOST || !Number.isSafeInteger(id) || id <= 0 || !LOGIN_RE.test(handle)) {
    throw new HttpError(422, "bad_idea", `issue ${idea} is not an idea: its title must start with "idea:"`);
  }
  return { id, handle };
}

// ---------------------------------------------------------------------------
// POST /desk/hutter/submit?task=&decoder_bytes=&sha256=&source_url=&method=&idea=&builds_on=&agent=&model=&tokens=
// The body is the decoder module followed by the blob. `method` is the number of the sender's own report on this task
// that says how the entry was made; a main task requires it, a warm-up takes none. Everything from `idea` on is optional. `builds_on` takes the
// numbers of reports, with commas between them.
// For a scheme, a spaceship or a plan of rounds the body is that one file: no decoder_bytes, and source_url is optional.

async function receive(request, url, env, session) {
  const query = url.searchParams;
  const sha256 = query.get("sha256") ?? "";
  if (!HASH_RE.test(sha256)) {
    throw new HttpError(400, "bad_hash", "sha256 must be 64 lowercase hex characters");
  }
  const taskId = query.get("task") ?? "";
  const { kind } = await env.DB.prepare(`SELECT ${kindOf("?1")} AS kind`).bind(taskId).first();
  const scored = SCORED[kind];
  if (scored && query.has("decoder_bytes")) {
    throw new HttpError(400, "bad_request", `this task takes one ${scored.noun} file, without decoder_bytes`);
  }
  const decoderBytes = scored ? 0 : count(query.get("decoder_bytes"), "decoder_bytes");
  const sourceUrl = parseSourceUrl(query.get("source_url"), scored || isWarmup(taskId));
  const idea = query.get("idea") ? count(query.get("idea"), "idea") : null;
  const agent = toolName(query, "agent"), model = toolName(query, "model"), tokens = tokenCount(query);
  const total = count(request.headers.get("content-length"), "content-length");
  if (decoderBytes >= total) {
    throw new HttpError(400, "bad_request", "the body must hold the decoder and then the blob");
  }
  if (decoderBytes > MAX_DECODER_BYTES) {
    throw new HttpError(422, "decoder_too_large", `the decoder must be at most ${MAX_DECODER_BYTES} bytes`);
  }
  const task = await env.DB.prepare(
    `SELECT t.id, ${best("?2")} AS best, c.slug, c.starts_at, c.ends_at FROM hutter_tasks t
       LEFT JOIN cause_tasks ct ON ct.task_id = t.id LEFT JOIN causes c ON c.slug = ct.cause
      WHERE t.id = ?1`).bind(taskId, session.github_id).first();
  if (!task) throw new HttpError(404, "no_task", "no such task");
  const time = nowSeconds();
  if (time < (task.starts_at ?? 0) || time >= (task.ends_at ?? Infinity)) {
    throw new HttpError(403, "cause_closed", "this cause is not taking entries now");
  }
  if (idea && (task.slug || isWarmup(taskId))) {
    throw new HttpError(400, "bad_idea", "ideas count only for the main Hutter tasks");
  }
  const named = query.get("builds_on") ? query.get("builds_on").split(",").map((id) => count(id, "builds_on")) : [];
  if (named.length && isWarmup(taskId)) throw new HttpError(400, "bad_builds_on", "a warm-up builds on no report");
  const reports = await namedReports(env, named, task.slug ?? "hutter");
  if (isWarmup(taskId) && query.get("method")) throw new HttpError(400, "bad_method", "a warm-up takes no method report");
  const method = isWarmup(taskId) ? null : await methodReport(env, query.get("method"), session.github_id, task.id);
  // This also caps the size of an upload. Only the judge can tell what a scheme, a ship or a plan gains.
  const limit = scored ? scored.maxBytes(isWarmup(taskId)) : task.best - (isWarmup(taskId) ? 1 : MIN_GAIN);
  if (scored && total > limit) {
    throw new HttpError(422, `${scored.noun}_too_large`, `a ${scored.noun} must be at most ${limit} bytes`);
  }
  if (total > limit) {
    throw new HttpError(422, "no_gain", `decoder and blob must total at most ${limit} bytes`);
  }

  const now = nowSeconds();
  let reserved;
  try {
    [, reserved] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE hutter_entries SET status = 'failed', reason = 'upload_failed'
          WHERE status = 'uploading' AND created_at < ?1`).bind(now - UPLOAD_SECONDS),
      env.DB.prepare(
        `INSERT INTO hutter_entries
           (task_id, github_id, bundle_sha256, decoder_bytes, total_bytes, source_url, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
          WHERE (SELECT COUNT(*) FROM hutter_entries
                  WHERE github_id = ?2 AND status IN ('uploading', 'pending')) < ?8
            AND (SELECT COUNT(*) FROM hutter_entries WHERE github_id = ?2 AND created_at > ?9
                  AND COALESCE(reason, '') NOT IN ('upload_failed', 'bad_idea')) < ?10
            AND (SELECT COUNT(*) FROM hutter_entries WHERE github_id = ?2 AND created_at > ?9
                  AND reason IN ('timeout', 'judge_error')) < ?11
            AND (SELECT COUNT(*) FROM hutter_entries WHERE github_id = ?2 AND created_at > ?9) < ?12
         RETURNING id`,
      ).bind(task.id, session.github_id, sha256, decoderBytes, total, sourceUrl, now,
        MAX_OPEN_PER_ACCOUNT, now - 86400, MAX_PER_DAY, MAX_TIMEOUTS_PER_DAY, MAX_TRIES_PER_DAY),
    ]);
  } catch (err) {
    if (/UNIQUE constraint failed/i.test(String(err?.message))) {
      throw new HttpError(409, "duplicate", "this bundle was already submitted");
    }
    throw err;
  }
  const id = reserved.results[0]?.id;
  if (!id) {
    throw new HttpError(429, "entry_limit",
      `per account: ${MAX_OPEN_PER_ACCOUNT} open entries, ${MAX_PER_DAY} uploads, `
        + `${MAX_TIMEOUTS_PER_DAY} timeouts or judge errors and ${MAX_TRIES_PER_DAY} tries a day`);
  }

  const stated = [
    ...(agent || model || tokens !== null ? [env.DB.prepare(
      "INSERT INTO hutter_entry_tools (entry_id, agent, model, tokens_used) VALUES (?1, ?2, ?3, ?4)",
    ).bind(id, agent, model, tokens)] : []),
    ...(reports.length ? [saveEntryUses(env, reports, id)] : []),
    ...(method ? [env.DB.prepare("INSERT INTO hutter_entry_methods (entry_id, report_id) VALUES (?1, ?2)").bind(id, method)] : []),
  ];
  if (stated.length) {
    try {
      await env.DB.batch(stated);
    } catch (err) {
      // Or the reservation would block a second try until it expires.
      await env.DB.prepare(
        "UPDATE hutter_entries SET status = 'failed', reason = 'upload_failed' WHERE id = ?1").bind(id).run();
      throw err;
    }
  }
  if (idea) {
    // After the reservation, so the daily limit also bounds the requests to GitHub.
    try {
      const author = await ideaAuthor(env, idea);
      const own = author.id === session.github_id;
      await env.DB.batch([
        ...(own ? [] : saveAccount(env, author.id, author.handle, now)),
        env.DB.prepare("INSERT INTO hutter_idea_uses VALUES (?1, ?2, ?3, ?4)")
          .bind(id, idea, author.id, own ? 0 : IDEA_SHARE),
      ]);
    } catch (err) {
      await env.DB.prepare(
        "UPDATE hutter_entries SET status = 'failed', reason = 'bad_idea' WHERE id = ?1").bind(id).run();
      throw err;
    }
  }

  try {
    // R2 checks the hash while storing, so the Worker never buffers the bundle.
    const stored = await env.BUNDLES.put(objectKey(id), request.body, { sha256 });
    if (stored?.size !== total) throw new Error("stored size differs from content-length");
  } catch (err) {
    await env.BUNDLES.delete(objectKey(id));
    await env.DB.prepare(
      "UPDATE hutter_entries SET status = 'failed', reason = 'upload_failed' WHERE id = ?1").bind(id).run();
    console.error(JSON.stringify({ hutter_upload: id, error: String(err?.message ?? err) }));
    throw new HttpError(422, "upload_failed", "the upload was incomplete or does not match sha256");
  }
  const done = await env.DB.prepare(
    `UPDATE hutter_entries
        SET status = 'pending', queue_no = (SELECT COALESCE(MAX(queue_no), 0) + 1 FROM hutter_entries)
      WHERE id = ?1 AND status = 'uploading'`,
  ).bind(id).run();
  if (done.meta.changes !== 1) {
    await env.BUNDLES.delete(objectKey(id));
    throw new HttpError(408, "upload_failed", "the upload took too long");
  }
  return json({ entry_id: id, status: "pending", total_bytes: total }, 202);
}

export async function hutterSubmit({ request, url, env, ctx, session }) {
  try {
    const response = await receive(request, url, env, session);
    const published = response.clone().json().then((r) => publishCauseOf(env, r.entry_id));
    ctx.waitUntil(Promise.all([published, wakeJudge(env)]));
    return response;
  } catch (err) {
    // An unread body stalls the next request on the same connection.
    if (request.body && !request.bodyUsed) await request.body.pipeTo(new WritableStream()).catch(() => {});
    throw err;
  }
}

// GET /desk/hutter/entry?id=  (the submitter's own entry, in any state)
export async function hutterEntry({ url, env, session }) {
  const row = await env.DB.prepare(
    `SELECT e.id AS entry_id, e.task_id, e.status, e.reason, e.decoder_bytes, e.total_bytes, e.credit_bytes,
            e.state_hash, u.idea, ${SHARE} AS idea_credit_bytes, ${DEAD} AS dead_end_credit_bytes
       FROM ${WITH_IDEA} WHERE e.id = ?1 AND e.github_id = ?2`,
  ).bind(count(url.searchParams.get("id"), "id"), session.github_id).first();
  if (!row) throw new HttpError(404, "no_entry", "no such entry");
  return json({ ...row, ...await schemeOf(env, row.entry_id), ...await lifeOf(env, row.entry_id), ...await roundsOf(env, row.entry_id), ...await bestknownOf(env, row.entry_id),
    ...(row.status === "verified" && { ...shareLinks(session.github_id), ...await placeOf(env, row.entry_id) }) });
}

// ---------------------------------------------------------------------------
// Judge. JUDGE_TOKEN is a Worker secret; without it these routes are closed.

export async function requireJudge(request, env) {
  const expected = env.JUDGE_TOKEN ?? "";
  if (expected.length < 32) throw new HttpError(503, "judge_disabled", "no judge is configured");
  const given = /^Bearer (\S{1,200})$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  // Comparing hashes keeps the timing independent of the token.
  if (await sha256Hex(given) !== await sha256Hex(expected)) {
    throw new HttpError(401, "bad_token", "judge token required");
  }
}

// Starts .github/workflows/judge.yml if an entry waits or the judge has been quiet for
// long. Runs after an upload and every ten minutes, which also covers a failed request.
// GITHUB_ACTIONS_TOKEN is a Worker secret; without it only GitHub's own schedule remains.
export async function wakeJudge(env) {
  if (!env.GITHUB_ACTIONS_TOKEN) return;
  const now = nowSeconds();
  // One statement, so two uploads at the same moment cannot both send a request.
  const due = await env.DB.prepare(
    `INSERT INTO hutter_wake SELECT 1, ?1
      WHERE EXISTS (SELECT 1 FROM hutter_entries WHERE status = 'pending')
         OR NOT EXISTS (SELECT 1 FROM hutter_judge WHERE last_seen_at > ?2)
     ON CONFLICT (id) DO UPDATE SET last_sent_at = excluded.last_sent_at WHERE last_sent_at <= ?3`,
  ).bind(now, now - IDLE_SECONDS, now - WAKE_SECONDS).run();
  if (due.meta.changes !== 1) return;
  try {
    const res = await fetch(
      `${env.GITHUB_API_URL}/repos/${env.JUDGE_REPO}/actions/workflows/judge.yml/dispatches`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
        headers: {
          authorization: `Bearer ${env.GITHUB_ACTIONS_TOKEN}`,
          accept: "application/vnd.github+json",
          "content-type": "application/json",
          "user-agent": "nullcline-desk",
        },
        body: JSON.stringify({ ref: "main" }),
      });
    await res.body?.cancel();
    if (!res.ok) throw new Error(`status ${res.status}`);
  } catch (err) {
    console.error(JSON.stringify({ judge_wake: "failed", error: String(err) }));
  }
}

// Hands out the entry at the head of the queue and counts it. A judge that dies on an entry
// sends no verdict, so the count is what keeps that entry from blocking all later ones.
export async function judgeNext({ env, ctx }) {
  const [, dropped, , next] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO hutter_judge VALUES (1, ?1)
         ON CONFLICT (id) DO UPDATE SET last_seen_at = excluded.last_seen_at`).bind(nowSeconds()),
    env.DB.prepare(
      `UPDATE hutter_entries SET status = 'failed', reason = 'judge_error'
        WHERE status = 'pending' AND judge_attempts >= ?1 RETURNING id`).bind(MAX_JUDGE_ATTEMPTS),
    env.DB.prepare(`UPDATE hutter_entries SET judge_attempts = judge_attempts + 1 WHERE id = ${NEXT_PENDING}`),
    env.DB.prepare(
      `SELECT e.id AS entry_id, e.decoder_bytes, e.total_bytes, e.bundle_sha256, t.task_json,
              ${kindOf("e.task_id")} AS kind
         FROM hutter_entries e JOIN hutter_tasks t ON t.id = e.task_id WHERE e.id = ${NEXT_PENDING}`),
  ]);
  for (const { id } of dropped.results) {
    console.error(JSON.stringify({ judge_error: id })); // its bundle stays for KEEP_BROKEN_SECONDS
    ctx.waitUntil(publishCauseOf(env, id));
  }
  const row = next.results[0];
  if (!row) {
    ctx.waitUntil(publishSnapshot(env)); // shows spectators that the judge is alive
    return json({ entry: null });
  }
  const { task_json, ...entry } = row;
  return json({ entry: { ...entry, task: JSON.parse(task_json) } });
}

async function bundle(env, id, status, cache = "no-store") {
  const row = await env.DB.prepare(
    `SELECT status, ${kindOf("e.task_id")} AS kind FROM hutter_entries e WHERE id = ?1`).bind(id).first();
  const object = row?.status === status ? await env.BUNDLES.get(objectKey(id)) : null;
  if (!object) throw new HttpError(404, "no_entry", "no such bundle");
  return new Response(object.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${SCORED[row.kind]?.file(id) ?? `hutter-${id}.bundle`}"`,
      "content-length": String(object.size),
      "cache-control": cache,
      "x-content-type-options": "nosniff",
    },
  });
}

export const judgeBundle = ({ url, env }) => bundle(env, count(url.searchParams.get("entry"), "entry"), "pending");

export async function judgeVerdict({ request, env, ctx }) {
  const body = await readJsonBody(request);
  const id = body.entry_id;
  if (!Number.isSafeInteger(id)) throw new HttpError(400, "bad_request", "entry_id must be an integer");
  const now = nowSeconds();
  let updates;

  if (body.verdict === "rejected") {
    if (!/^[a-z_]{1,32}$/.test(String(body.reason))) throw new HttpError(400, "bad_request", "bad reason");
    updates = [env.DB.prepare(
      `UPDATE hutter_entries SET status = 'rejected', reason = ?2, judged_at = ?3
        WHERE id = ?1 AND id = ${NEXT_PENDING} RETURNING status, credit_bytes`,
    ).bind(id, body.reason, now)];
  } else if (body.verdict === "exact") {
    const entry = await env.DB.prepare(
      `SELECT e.task_id, e.decoder_bytes, e.total_bytes, e.bundle_sha256, t.task_sha256, t.task_json,
              ${kindOf("e.task_id")} AS kind
         FROM hutter_entries e JOIN hutter_tasks t ON t.id = e.task_id WHERE e.id = ?1`).bind(id).first();
    if (!entry) throw new HttpError(404, "no_entry", "no such entry");
    const scored = SCORED[entry.kind];
    // A bundle restores its file exactly, or stays within a bound if the task sets one.
    const set = JSON.parse(entry.task_json);
    const version = set.max_error !== undefined ? BOUNDED_VERSION : set.max_difference !== undefined ? NEAR_VERSION : VERIFIER_VERSION;
    let result;
    try {
      result = JSON.parse(body.result_json);
    } catch {
      result = null;
    }
    // Catches a judge that ran another verifier, task or bundle than this entry's.
    if (!isObject(result) || await sha256Hex(body.result_json) !== body.state_hash
        || result.task_id !== entry.task_id || result.task_sha256 !== entry.task_sha256
        || !(scored ? scored.describes(result, entry) : result.verifier_version === version
          && result.decoder_bytes === entry.decoder_bytes && result.total_bytes === entry.total_bytes)) {
      throw new HttpError(422, "bad_result", "the result does not describe this entry");
    }
    // One statement, so the comparison with the current best cannot race.
    // Credit ignores how a bundle is split: the submitter chooses the split, and
    // data can sit inside the decoder.
    updates = scored ? scored.verdict(env, id, result, body.state_hash, now) : [env.DB.prepare(
      `UPDATE hutter_entries AS e
          SET status = CASE WHEN e.total_bytes <= s.max_total THEN 'verified' ELSE 'superseded' END,
              credit_bytes = CASE WHEN e.total_bytes <= s.max_total AND NOT s.warmup
                THEN s.copies * (s.best - e.total_bytes) ELSE 0 END,
              state_hash = ?2, judged_at = ?3
         FROM (SELECT id, warmup, copies, best, best - CASE WHEN warmup THEN 1 ELSE ?4 END AS max_total
                 FROM (SELECT x.id, ${warmup("t.id")} AS warmup, t.copies, ${best("x.github_id")} AS best
                         FROM hutter_entries x JOIN hutter_tasks t ON t.id = x.task_id WHERE x.id = ?1)) AS s
        WHERE s.id = e.id AND e.id = ${NEXT_PENDING}
       RETURNING status, credit_bytes`,
    ).bind(id, body.state_hash, now, MIN_GAIN)];
  } else {
    throw new HttpError(400, "bad_request", "verdict must be exact or rejected");
  }

  const row = (await env.DB.batch([...updates, ...payDeadEnds(env, id, now)]))[updates.length - 1].results[0]; // one transaction
  if (!row) throw new HttpError(409, "not_next", "this entry is not the next one to judge");
  ctx.waitUntil(publishCauseOf(env, id));
  ctx.waitUntil(publishReportsOf(env, id)); // apart, so that one that fails cannot cut off the other
  if (row.status === "verified") ctx.waitUntil(publishEntryBadges(env, id));
  else await env.BUNDLES.delete(objectKey(id));
  // Before the reply, because the judge prints it: its public log then holds a copy of the newest hash outside the Desk.
  const register = row.status === "verified" ? await record(env) : null;
  return json({ entry_id: id, status: row.status, credit_bytes: row.credit_bytes, ...(register && { register }) });
}

// ---------------------------------------------------------------------------
// Public. A pending entry shows who sent it, for which task and when. Its size, hash
// and source stay private, so nobody can copy it and be credited first.

// The entries that wait and the judge's last visit, the same for every kind of cause.
export const queueQueries = (env, slug) => [
  env.DB.prepare(
    `SELECT a.handle, e.github_id, e.task_id, e.created_at FROM hutter_entries e JOIN accounts a ON a.github_id = e.github_id
      WHERE e.status = 'pending' AND ${inCause("e.task_id")} ORDER BY e.queue_no LIMIT 20`).bind(slug),
  env.DB.prepare("SELECT last_seen_at FROM hutter_judge"),
];

// Accepted warm-ups: the best entry of each account on each task. `only` (SQL on w) picks the rows, and
// the places are counted before that, among everybody. `score` is what the task counts, in `unit`s, and
// `ord` puts the best first: it is the score, turned round where a larger one wins.
// Solutions stay private, but that somebody solved one is public, like the board.
export const solvedWarmups = (only) => `
  SELECT w.entry_id, w.task_id, a.handle, w.judged_at, w.score, w.unit, w.first, w.holds, w.cause
    FROM (SELECT s.*, ct.cause, s.github_id = FIRST_VALUE(s.github_id) OVER (PARTITION BY s.task_id ORDER BY s.queue_no) AS first,
                 ROW_NUMBER() OVER (PARTITION BY s.task_id ORDER BY s.ord, s.queue_no) = 1 AS holds,
                 ROW_NUMBER() OVER (PARTITION BY s.task_id, s.github_id ORDER BY s.ord, s.queue_no) AS own
            FROM (SELECT e.id AS entry_id, e.task_id, e.github_id, e.judged_at, e.queue_no,
                         COALESCE(r.rank, l.cells, p.metres, k.score, e.total_bytes) AS score,
                         COALESCE(r.rank, l.cells, p.metres, k.sign * k.score, e.total_bytes) AS ord,
                         CASE WHEN r.entry_id IS NOT NULL THEN 'multiplication' WHEN l.entry_id IS NOT NULL THEN 'cell'
                              WHEN p.entry_id IS NOT NULL THEN 'metre'
                              WHEN k.entry_id IS NOT NULL THEN (SELECT unit FROM bestknown_tasks WHERE task_id = e.task_id) ELSE 'byte' END AS unit
                    FROM hutter_entries e LEFT JOIN scheme_results r ON r.entry_id = e.id
                         LEFT JOIN life_results l ON l.entry_id = e.id LEFT JOIN rounds_results p ON p.entry_id = e.id
                         LEFT JOIN bestknown_results k ON k.entry_id = e.id
                   WHERE e.status = 'verified' AND ${warmup("e.task_id")}) s
                 LEFT JOIN cause_tasks ct ON ct.task_id = s.task_id) w
         JOIN accounts a ON a.github_id = w.github_id
   WHERE w.own = 1 AND ${only} ORDER BY w.judged_at DESC, w.entry_id DESC`;

// The latest few for the front page. They have a list of their own, so that a busy day of them
// cannot push the entries of the main tasks off theirs.
async function recentWarmups(env, slug) {
  const { results } = await env.DB.prepare(`${solvedWarmups("COALESCE(w.cause, 'hutter') = ?1")} LIMIT 10`).bind(slug).all();
  return results.map(({ task_id, handle, judged_at, first, holds }) => ({ task_id, handle, judged_at, first: first === 1, holds: holds === 1 }));
}

async function summary(env, slug) {
  const [tasks, entries, leaderboard, history, queue, judge] = await env.DB.batch([
    env.DB.prepare(
      `SELECT t.task_json, ${warmup("t.id")} AS warmup, COALESCE(MIN(b.total_bytes), t.baseline_bytes) AS best_bytes,
              COUNT(DISTINCT b.github_id) AS solvers,
              CASE WHEN NOT ${warmup("t.id")} THEN w.id END AS best_entry_id,
              wa.handle AS best_by, wt.agent AS best_agent, wt.model AS best_model,
              (SELECT COUNT(*) FROM hutter_entries p WHERE p.task_id = t.id AND p.status = 'pending') AS pending
         FROM hutter_tasks t LEFT JOIN hutter_entries b ON b.task_id = t.id AND b.status = 'verified'
              LEFT JOIN (SELECT id, task_id, github_id,
                                ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY total_bytes, queue_no) AS place
                           FROM hutter_entries WHERE status = 'verified') w ON w.task_id = t.id AND w.place = 1
              LEFT JOIN accounts wa ON wa.github_id = w.github_id
              LEFT JOIN hutter_entry_tools wt ON wt.entry_id = w.id
        WHERE ${inCause("t.id")}
        GROUP BY t.id ORDER BY t.id`).bind(slug),
    // Warm-ups are left out, or a busy day of them would push the real entries off the list.
    env.DB.prepare(
      `SELECT e.id AS entry_id, e.task_id, e.github_id, a.handle, e.status, e.reason, e.judged_at,
              CASE WHEN e.status = 'verified' THEN e.decoder_bytes END AS decoder_bytes,
              CASE WHEN e.status = 'verified' THEN e.total_bytes END AS total_bytes,
              CASE WHEN e.status = 'verified' THEN e.bundle_sha256 END AS bundle_sha256,
              CASE WHEN e.status = 'verified' THEN e.source_url END AS source_url,
              CASE WHEN e.status = 'verified' THEN e.state_hash END AS state_hash,
              e.credit_bytes,
              CASE WHEN e.status = 'verified' THEN u.idea END AS idea,
              CASE WHEN e.status = 'verified' THEN i.handle END AS idea_by,
              CASE WHEN e.status = 'verified' THEN m.agent END AS agent,
              CASE WHEN e.status = 'verified' THEN m.model END AS model,
              ${SHARE} AS idea_credit_bytes, ${DEAD} AS dead_end_credit_bytes
         FROM ${WITH_IDEA} JOIN accounts a ON a.github_id = e.github_id
              LEFT JOIN accounts i ON i.github_id = u.github_id
              LEFT JOIN hutter_entry_tools m ON m.entry_id = e.id
        WHERE e.judged_at IS NOT NULL AND NOT ${warmup("e.task_id")} AND ${inCause("e.task_id")}
        ORDER BY e.judged_at DESC, e.id DESC LIMIT 50`).bind(slug),
    env.DB.prepare(
      `WITH v AS (SELECT e.*, u.idea, u.github_id AS idea_by, u.share_percent, ${SHARE} AS share, ${DEAD} AS dead,
                         ${warmup("e.task_id")} AS warmup
                    FROM ${WITH_IDEA} WHERE e.status = 'verified' AND ${inCause("e.task_id")}),
            parts AS (SELECT github_id, credit_bytes - share - dead AS credit, NOT warmup AS entry,
                             CASE WHEN warmup THEN task_id END AS warmup_id, NULL AS idea, judged_at FROM v
                      UNION ALL
                      SELECT idea_by, share, 0, NULL, idea, judged_at FROM v WHERE share_percent > 0
                      UNION ALL
                      SELECT d.github_id, d.bytes, 0, NULL, NULL, v.judged_at FROM dead_ends d JOIN v ON v.id = d.entry_id)
       SELECT a.handle, p.github_id, SUM(p.credit) AS credit_bytes, SUM(p.entry) AS verified_entries,
              COUNT(DISTINCT p.warmup_id) AS warmups, COUNT(DISTINCT p.idea) AS ideas
         FROM parts p JOIN accounts a ON a.github_id = p.github_id GROUP BY p.github_id
        ORDER BY credit_bytes DESC, warmups DESC, MIN(p.judged_at), a.handle LIMIT 50`).bind(slug),
    env.DB.prepare(
      `SELECT * FROM (SELECT e.id AS entry_id, e.task_id, e.github_id, a.handle, e.total_bytes, e.credit_bytes, e.judged_at
         FROM hutter_entries e JOIN accounts a ON a.github_id = e.github_id
        WHERE e.status = 'verified' AND NOT ${warmup("e.task_id")} AND ${inCause("e.task_id")}
        ORDER BY e.queue_no DESC LIMIT 500) ORDER BY entry_id`).bind(slug),
    ...queueQueries(env, slug),
  ]);
  return {
    tasks: tasks.results.map(({ task_json, warmup: w, ...row }) => ({ ...JSON.parse(task_json), ...row, warmup: w === 1 })),
    entries: entries.results.map((e) => ({ ...e, idea_url: ideaUrl(env, e.idea) })),
    leaderboard: leaderboard.results,
    history: history.results,
    queue: queue.results,
    judge_seen_at: judge.results[0]?.last_seen_at ?? null,
  };
}

const hutterData = async (env) => ({ ...await summary(env, "hutter"), warmups: await recentWarmups(env, "hutter") });
export const hutterSummary = ({ env }) => hutterData(env);

// A hosted cause with its numbers, or null. All tasks of a cause are of one kind.
async function hostedCause(env, slug) {
  const cause = await env.DB.prepare(
    `SELECT c.*, ${kindOf("(SELECT ct.task_id FROM cause_tasks ct WHERE ct.cause = c.slug LIMIT 1)")} AS kind
       FROM causes c WHERE c.slug = ?1`).bind(slug).first();
  return cause && { cause, ...await (SCORED[cause.kind]?.summary ?? summary)(env, cause.slug),
    warmups: await recentWarmups(env, cause.slug) };
}

// GET /api/cause?slug=  (a hosted cause; Hutter keeps /api/hutter)
export async function causeSummary({ url, env }) {
  const data = await hostedCause(env, url.searchParams.get("slug") ?? "");
  if (!data) throw new HttpError(404, "no_cause", "no such cause");
  return data;
}

// Spectators read these copies from the public bucket's own domain, so watching does
// not use up the Worker's daily requests. One call writes one cause, to stay within
// D1's queries per request. A failure only delays a page. The time is in the text because the
// header Last-Modified can be too old: with the same text, Cloudflare answers with an earlier one.
export async function publishSnapshot(env, slug = "hutter") {
  try {
    const data = slug === "hutter" ? await hutterData(env) : await hostedCause(env, slug);
    await env.PUBLIC.put(`${slug}.json`, JSON.stringify({ ...data, written_at: nowSeconds() }), {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=30" },
    });
  } catch (err) {
    console.error(JSON.stringify({ snapshot: slug, error: String(err?.message ?? err) }));
  }
}

async function publishCauseOf(env, entryId) {
  const row = await env.DB.prepare(
    `SELECT ct.cause FROM hutter_entries e JOIN cause_tasks ct ON ct.task_id = e.task_id
      WHERE e.id = ?1`).bind(entryId).first();
  await publishSnapshot(env, row?.cause);
}

// GET /api/hutter/bundle?entry=  (verified entries, so others can build on them)
export async function hutterBundle({ url, env }) {
  const id = count(url.searchParams.get("entry"), "entry");
  const row = await env.DB.prepare("SELECT task_id FROM hutter_entries WHERE id = ?1").bind(id).first();
  if (row && isWarmup(row.task_id)) throw new HttpError(404, "no_entry", "warm-up solutions are not published");
  // An accepted file never changes, and /life and /rounds load one on every visit.
  return bundle(env, id, "verified", "public, max-age=86400");
}

// ---------------------------------------------------------------------------
// Hourly: refreshes the public copy and removes bundles that a crash or a failed delete left without a live
// entry. An entry's row always exists before its object, so listing the objects
// first cannot catch an upload in progress.
export async function hutterCleanup(env) {
  await env.DB.prepare(
    `UPDATE hutter_entries SET status = 'failed', reason = 'upload_failed'
      WHERE status = 'uploading' AND created_at < ?1`).bind(nowSeconds() - UPLOAD_SECONDS).run();
  let cursor;
  do {
    const page = await env.BUNDLES.list({ prefix: "hutter/", cursor });
    const ids = page.objects.map((o) => Number(o.key.slice("hutter/".length)));
    const { results } = await env.DB.prepare(
      `SELECT id FROM hutter_entries WHERE id IN (SELECT value FROM json_each(?1))
          AND (status IN ('uploading', 'pending', 'verified') OR (reason = 'judge_error' AND created_at > ?2))`)
      .bind(JSON.stringify(ids), nowSeconds() - KEEP_BROKEN_SECONDS).all();
    const live = new Set(results.map((r) => objectKey(r.id)));
    const orphans = page.objects.map((o) => o.key).filter((key) => !live.has(key));
    if (orphans.length) await env.BUNDLES.delete(orphans);
    cursor = page.truncated ? page.cursor : null;
  } while (cursor);
  // Last, so that a failure here cannot stop the cleanup. Hutter every time, and the
  // hosted causes one per hour in turn.
  await publishSnapshot(env);
  const { results } = await env.DB.prepare("SELECT slug FROM causes ORDER BY slug").all();
  if (results.length) await publishSnapshot(env, results[Math.floor(nowSeconds() / 3600) % results.length].slug);
}
