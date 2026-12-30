// Nullcline Desk API: hands out simulation tasks, collects results and marks a
// task verified once enough different GitHub accounts submit the same state_hash.

import { authDevice, authLogout, authMe, authToken, authWebStart, authWebToken, requireSession } from "./auth.js";
import { GITHUB_ONLY, googleStart, googleToken, isGoogle } from "./google.js";
import {
  HttpError, clientNetwork, isObject, json, nowSeconds, rateLimit, readJsonBody, sha256Hex,
} from "./http.js";
import {
  causeSummary, hutterBundle, hutterCleanup, hutterEntry, hutterSubmit, hutterSummary, judgeBundle, judgeNext, judgeVerdict,
  publishSnapshot, requireJudge, wakeJudge,
} from "./hutter.js";
import { postFeedback } from "./feedback.js";
import { entryPage, profilePage, publishTaskBadges, refreshRecentBadges, reportPage } from "./records.js";
import { apiRegister, record, registerPage } from "./register.js";
import { apiReports, postReport, refreshReports, withdrawReport } from "./reports.js";
import { apiWorking, postWorking, refreshWorking, stopWorking } from "./working.js";
import { advanceWorld, publishWorld, worldDesign, worldDesigns, worldLog, worldState, worldSummary } from "./world.js";

const LEASE_SECONDS = 20 * 60;
const MAX_LEASE_LIFETIME = 24 * 3600; // renewals stop here, so no task is held forever
const MAX_LEASES_PER_ACCOUNT = 3;
const MAX_RESULT_CHARS = 64 * 1024;
const POINTS = { compute: 10, evidence: 15, discovery: 25 };

const PHASES = {
  "mars-038g-human": ["extinct", "bottleneck_fragile", "adapted_stable"],
  "ocean-plus4c": ["total_collapse", "trophic_shift", "coexistence_adapted"],
};
const VERDICTS = ["supported", "contradicted", "inconclusive"];

const HASH_RE = /^[0-9a-f]{64}$/;
const DOI_RE = /^10\.\d{4,9}\/[^\s"<>]{1,200}$/;

// The handle comes from the session. Clients may still name the handle they
// expect, which catches being signed in as the wrong account.
function checkHandle(raw, session) {
  if (raw === null || raw === undefined) return;
  if (String(raw).trim().replace(/^@/, "").toLowerCase() !== session.handle) {
    throw new HttpError(403, "wrong_handle", `you are signed in as ${session.handle}`);
  }
}

function sameParams(a, b) {
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

// ---------------------------------------------------------------------------
// GET /desk/next

async function deskNext(url, env, session) {
  checkHandle(url.searchParams.get("handle"), session);
  const { github_id: githubId, handle } = session;
  const kind = url.searchParams.get("kind") ?? "compute";
  if (kind !== "compute" && kind !== "evidence") {
    throw new HttpError(400, "bad_kind", "kind must be compute or evidence");
  }
  const now = nowSeconds();
  const leaseId = crypto.randomUUID();

  // One statement picks the task and creates the lease, so concurrent requests
  // cannot exceed the per-account limit. A task is offered only while its best
  // agreement so far plus its live leases is short of consensus; a disputed
  // task therefore stays available until a tie-breaker arrives.
  const [, inserted] = await env.DB.batch([
    env.DB.prepare("DELETE FROM leases WHERE expires_at <= ?1").bind(now),
    env.DB.prepare(
      `INSERT INTO leases (lease_id, task_id, github_id, expires_at, created_at)
       SELECT ?1, t.id, ?2, ?3, ?4
         FROM tasks t
        WHERE t.kind = ?5 AND t.status = 'open'
          AND (SELECT COUNT(*) FROM leases WHERE github_id = ?2) < ?6
          AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.task_id = t.id AND s.github_id = ?2)
          AND NOT EXISTS (SELECT 1 FROM leases l WHERE l.task_id = t.id AND l.github_id = ?2)
          AND (SELECT COUNT(*) FROM leases l WHERE l.task_id = t.id)
            + COALESCE((SELECT COUNT(*) FROM submissions s WHERE s.task_id = t.id
                         GROUP BY s.state_hash ORDER BY COUNT(*) DESC LIMIT 1), 0)
            < t.required_consensus
        ORDER BY (SELECT COUNT(*) FROM submissions s WHERE s.task_id = t.id) DESC,
                 t.created_at, t.id
        LIMIT 1
       RETURNING task_id`,
    ).bind(leaseId, githubId, now + LEASE_SECONDS, now, kind, MAX_LEASES_PER_ACCOUNT),
  ]);

  const taskId = inserted.results[0]?.task_id;
  if (!taskId) {
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM leases WHERE github_id = ?1")
      .bind(githubId).first();
    if (n >= MAX_LEASES_PER_ACCOUNT) {
      throw new HttpError(429, "lease_limit",
        `an account may hold at most ${MAX_LEASES_PER_ACCOUNT} leases at once`);
    }
    return json({ task: null, lease: null });
  }

  const t = await env.DB.prepare(
    `SELECT id, kind, scenario_id, params_json, seed, engine_version, required_consensus
       FROM tasks WHERE id = ?1`,
  ).bind(taskId).first();
  const { params_json, ...task } = t;
  return json({
    task: { ...task, params: JSON.parse(params_json) },
    lease: { lease_id: leaseId, handle, expires_at: now + LEASE_SECONDS },
  });
}

// ---------------------------------------------------------------------------
// POST /desk/beat

async function deskBeat(url, env, session) {
  const leaseId = url.searchParams.get("lease") ?? "";
  const now = nowSeconds();
  const row = await env.DB.prepare(
    `UPDATE leases SET expires_at = ?1 WHERE lease_id = ?2 AND expires_at > ?3 AND github_id = ?4 AND created_at > ?5
     RETURNING lease_id, task_id, expires_at`,
  ).bind(now + LEASE_SECONDS, leaseId, now, session.github_id,
    now - MAX_LEASE_LIFETIME).first();
  if (!row) throw new HttpError(410, "lease_gone", "lease is unknown or has expired");
  return json({ lease: row });
}

// ---------------------------------------------------------------------------
// POST /desk/submit

function parseDois(raw, required) {
  const list = raw ?? [];
  if (!Array.isArray(list) || list.length > 10) {
    throw new HttpError(400, "bad_doi", "doi_citations must be an array of at most 10 DOIs");
  }
  const dois = [...new Set(list.map((d) => String(d).trim().toLowerCase()))];
  if (!dois.every((d) => DOI_RE.test(d))) {
    throw new HttpError(400, "bad_doi", "each citation must be a bare DOI such as 10.1000/xyz123");
  }
  if (required && dois.length === 0) {
    throw new HttpError(400, "bad_doi", "evidence submissions need at least one DOI");
  }
  return dois;
}

function checkComputeResult(result, task) {
  const matches = result.scenario_id === task.scenario_id
    && result.engine_version === task.engine_version
    && result.seed === task.seed
    && sameParams(result.params, JSON.parse(task.params_json));
  if (!matches) {
    throw new HttpError(422, "wrong_task", "result does not belong to the leased task");
  }
  if (!PHASES[task.scenario_id]?.includes(result.phase_label)) {
    throw new HttpError(422, "bad_result", "unknown phase_label");
  }
}

function checkEvidenceResult(resultText, result, task) {
  // The verdict is hashed, so its text form has to be unique.
  const canonical = JSON.stringify({ task_id: task.id, verdict: result.verdict });
  if (!VERDICTS.includes(result.verdict) || resultText !== canonical) {
    throw new HttpError(422, "bad_result",
      `evidence result_json must be exactly {"task_id":"${task.id}","verdict":"${VERDICTS.join("|")}"}`);
  }
}

// Discoveries are stable adaptation, or the narrow band next to a tipping
// point: a fragile population that survived, or a food web that shifted
// without losing a guild.
function isDiscovery(result) {
  switch (result.phase_label) {
    case "adapted_stable":
    case "coexistence_adapted":
    case "bottleneck_fragile":
      return true;
    case "trophic_shift":
      return result.tipping_gen === null;
    default:
      return false;
  }
}

function evidenceParams(task, result) {
  return JSON.stringify({
    claim: `${task.scenario_id} reaches phase ${result.phase_label}`,
    instructions: "Find peer-reviewed work that supports or contradicts this regime; "
      + "submit a verdict and the DOIs.",
    phase_label: result.phase_label,
    source_params: JSON.parse(task.params_json),
    source_task_id: task.id,
  });
}

async function deskSubmit(request, env, ctx, session) {
  const body = await readJsonBody(request);
  checkHandle(body.handle, session);
  const { github_id: githubId } = session;
  const leaseId = String(body.lease_id ?? "");
  const stateHash = String(body.state_hash ?? "");
  const resultText = body.result_json;
  if (!HASH_RE.test(stateHash)) {
    throw new HttpError(400, "bad_hash", "state_hash must be 64 lowercase hex characters");
  }
  if (typeof resultText !== "string" || resultText.length > MAX_RESULT_CHARS) {
    throw new HttpError(400, "bad_result", "result_json must be a canonical JSON string");
  }

  const now = nowSeconds();
  const task = await env.DB.prepare(
    `SELECT t.*, l.github_id AS lease_owner FROM leases l JOIN tasks t ON t.id = l.task_id
      WHERE l.lease_id = ?1 AND l.expires_at > ?2`,
  ).bind(leaseId, now).first();
  if (!task) throw new HttpError(410, "lease_gone", "lease is unknown or has expired");
  if (task.lease_owner !== githubId) {
    throw new HttpError(403, "wrong_handle", "lease belongs to a different account");
  }

  // The hash must describe the submitted bytes, so equal hashes mean equal results.
  if (await sha256Hex(resultText) !== stateHash) {
    throw new HttpError(422, "hash_mismatch", "state_hash is not the sha256 of result_json");
  }
  let result;
  try {
    result = JSON.parse(resultText);
  } catch {
    throw new HttpError(422, "bad_result", "result_json is not valid JSON");
  }
  if (!isObject(result)) throw new HttpError(422, "bad_result", "result_json must be an object");

  const isCompute = task.kind === "compute";
  if (isCompute) checkComputeResult(result, task);
  else checkEvidenceResult(resultText, result, task);
  const dois = parseDois(body.doi_citations, !isCompute);
  const discovery = isCompute && isDiscovery(result);

  // D1 runs a batch as one transaction. Every step re-checks its own
  // precondition, so races and retries cannot double-count anything.
  const statements = [
    env.DB.prepare(
      `INSERT INTO submissions (task_id, github_id, state_hash, result_json, doi_citations_json, created_at)
       SELECT l.task_id, l.github_id, ?1, ?2, ?3, ?4
         FROM leases l JOIN tasks t ON t.id = l.task_id
        WHERE l.lease_id = ?5 AND l.github_id = ?6 AND l.expires_at > ?4 AND t.status = 'open'`,
    ).bind(stateHash, resultText, JSON.stringify(dois), now, leaseId, githubId),
    env.DB.prepare("DELETE FROM leases WHERE lease_id = ?1").bind(leaseId),
    env.DB.prepare(
      `UPDATE tasks
          SET status = 'verified', verified_hash = ?2, verified_result_json = ?3, verified_at = ?4,
              discovered_by = CASE WHEN ?5 = 1 THEN
                (SELECT github_id FROM submissions WHERE task_id = ?1 AND state_hash = ?2
                  ORDER BY id LIMIT 1) END
        WHERE id = ?1 AND status = 'open'
          AND (SELECT COUNT(DISTINCT github_id) FROM submissions
                WHERE task_id = ?1 AND state_hash = ?2) >= required_consensus`,
    ).bind(task.id, stateHash, resultText, now, discovery ? 1 : 0),
    env.DB.prepare(
      `INSERT INTO leaderboard (github_id, verified_compute_tasks, verified_evidence_tasks,
                                discoveries, points, updated_at)
       SELECT github_id, c, e, d, c * ?3 + e * ?4 + d * ?5, ?6 FROM (
         SELECT s.github_id AS github_id, SUM(t.kind = 'compute') AS c, SUM(t.kind = 'evidence') AS e,
                SUM(COALESCE(t.discovered_by = s.github_id, 0)) AS d
           FROM submissions s JOIN tasks t ON t.id = s.task_id
          WHERE t.status = 'verified' AND s.state_hash = t.verified_hash
            AND s.github_id IN (SELECT s2.github_id FROM submissions s2 JOIN tasks t2 ON t2.id = s2.task_id
                              WHERE s2.task_id = ?1 AND s2.state_hash = ?2
                                AND t2.status = 'verified' AND t2.verified_hash = ?2)
          GROUP BY s.github_id)
        WHERE true
       ON CONFLICT (github_id) DO UPDATE SET
         verified_compute_tasks = excluded.verified_compute_tasks,
         verified_evidence_tasks = excluded.verified_evidence_tasks,
         discoveries = excluded.discoveries,
         points = excluded.points,
         updated_at = excluded.updated_at`,
    ).bind(task.id, stateHash, POINTS.compute, POINTS.evidence, POINTS.discovery, now),
  ];
  if (discovery) {
    statements.push(env.DB.prepare(
      `INSERT OR IGNORE INTO tasks (id, kind, scenario_id, params_json, seed, engine_version, created_at)
       SELECT 'evidence-' || id, 'evidence', scenario_id, ?2, seed, engine_version, ?3
         FROM tasks WHERE id = ?1 AND status = 'verified' AND verified_hash = ?4`,
    ).bind(task.id, evidenceParams(task, result), now, stateHash));
  }

  let outcome;
  try {
    outcome = await env.DB.batch(statements);
  } catch (err) {
    if (/UNIQUE constraint failed/i.test(String(err?.message))) {
      throw new HttpError(409, "duplicate", "this account already submitted a result for the task");
    }
    throw err;
  }
  if (outcome[0].meta.changes !== 1) {
    throw new HttpError(409, "not_accepted", "lease or task is no longer open");
  }

  const state = await env.DB.prepare(
    `SELECT t.status, (SELECT handle FROM accounts WHERE github_id = t.discovered_by) AS discovered_by, t.required_consensus,
            (SELECT COUNT(*) FROM submissions WHERE task_id = t.id) AS submissions,
            (SELECT COUNT(*) FROM submissions WHERE task_id = t.id AND state_hash = ?2) AS agreeing,
            (SELECT id FROM tasks WHERE id = 'evidence-' || t.id) AS evidence_task_id
       FROM tasks t WHERE t.id = ?1`,
  ).bind(task.id, stateHash).first();
  const consensus = state.status === "verified" ? "verified"
    : state.agreeing < state.submissions ? "disputed" : "pending";
  if (consensus === "verified") ctx.waitUntil(publishTaskBadges(env, task.id, stateHash));
  return json({
    accepted: true,
    task_id: task.id,
    consensus,
    agreeing: state.agreeing,
    required: state.required_consensus,
    discovered_by: state.discovered_by,
    evidence_task_id: state.evidence_task_id,
  });
}

// ---------------------------------------------------------------------------
// Public read API. Hashes and results of open tasks are never exposed here:
// anyone could copy one and "agree" with it without running the simulation.

// Totals for the front page, as one row.
// - Naming an idea saves its author's account too (saveAccount), and paying a dead end its finder's, so an
//   account known only for that is no user. One who did sign in, but left no work and no live session, is missed.
// - A warm-up counts once per account, however often the account improves its own solution.
// - Tokens count for accepted entries only: a failed upload is sent again with the same number.
// - Multiplications and metres are summed apart and never enter the bytes. An accepted entry saved its distance
//   from the best one before it, so each sum is start minus best over the main tasks, as on the causes' own pages.
// - Evidence verdicts are left out of the progress, because no machine checks them.
const LAB_STATS = `
  WITH done AS (SELECT e.github_id, e.judged_at AS at, e.credit_bytes FROM hutter_entries e
                 WHERE e.status = 'verified' AND NOT (substr(e.task_id, 1, 7) = 'warmup-' AND EXISTS (
                   SELECT 1 FROM hutter_entries p WHERE p.task_id = e.task_id AND p.github_id = e.github_id
                      AND p.status = 'verified' AND p.queue_no < e.queue_no))),
       cells AS (SELECT t.*, EXISTS (SELECT 1 FROM submissions s WHERE s.task_id = t.id) AS has_result
                   FROM tasks t WHERE t.kind = 'compute')
  SELECT
    (SELECT COUNT(*) FROM accounts a
      WHERE ${GITHUB_ONLY("a.github_id")} AND (NOT (EXISTS (SELECT 1 FROM hutter_idea_uses u WHERE u.github_id = a.github_id)
                                                     OR EXISTS (SELECT 1 FROM dead_ends d WHERE d.github_id = a.github_id))
         OR EXISTS (SELECT 1 FROM sessions s WHERE s.github_id = a.github_id)
         OR EXISTS (SELECT 1 FROM hutter_entries e WHERE e.github_id = a.github_id)
         OR EXISTS (SELECT 1 FROM submissions s WHERE s.github_id = a.github_id))) AS github_users,
    (SELECT COUNT(*) FROM (SELECT github_id FROM done UNION
       SELECT s.github_id FROM submissions s JOIN cells c ON c.id = s.task_id
        WHERE c.status = 'verified' AND s.state_hash = c.verified_hash)) AS active_contributors,
    COALESCE((SELECT value FROM lab_counters WHERE key = 'total_sessions'), 0) AS total_sessions,
    (SELECT COUNT(*) FROM sessions WHERE expires_at > ?1) AS active_sessions,
    (SELECT SUM(m.tokens_used) FROM hutter_entry_tools m JOIN hutter_entries e ON e.id = m.entry_id
      WHERE e.status = 'verified') AS reported_tokens,
    (SELECT COUNT(m.tokens_used) FROM hutter_entry_tools m JOIN hutter_entries e ON e.id = m.entry_id
      WHERE e.status = 'verified') AS token_reports,
    EXISTS (SELECT 1 FROM hutter_tasks t WHERE NOT EXISTS (SELECT 1 FROM cause_tasks c WHERE c.task_id = t.id))
      + EXISTS (SELECT 1 FROM cells)
      + (SELECT COUNT(*) FROM causes c WHERE COALESCE(c.starts_at, 0) <= ?1 AND COALESCE(c.ends_at, ?1 + 1) > ?1
          AND EXISTS (SELECT 1 FROM cause_tasks t WHERE t.cause = c.slug)) AS active_causes,
    (SELECT COUNT(*) FROM done) AS verified_entries,
    (SELECT COUNT(*) FROM cells WHERE status = 'verified') AS verified_sim_cells,
    (SELECT COUNT(*) FROM cells) AS total_sim_cells,
    COALESCE((SELECT SUM(credit_bytes) FROM done), 0) AS bytes_saved_total,
    COALESCE((SELECT SUM(r.saved_multiplications) FROM scheme_results r JOIN hutter_entries e ON e.id = r.entry_id
      WHERE e.status = 'verified'), 0) AS multiplications_saved_total,
    COALESCE((SELECT SUM(r.saved_metres) FROM rounds_results r JOIN hutter_entries e ON e.id = r.entry_id
      WHERE e.status = 'verified'), 0) AS metres_saved_total,
    (SELECT COUNT(*) FROM done WHERE at > ?1 - 86400)
      + (SELECT COUNT(*) FROM cells WHERE status = 'verified' AND verified_at > ?1 - 86400) AS verified_24h,
    (SELECT COUNT(*) FROM hutter_entries WHERE status = 'pending')
      + (SELECT COUNT(*) FROM cells WHERE status = 'open' AND has_result) AS waiting_queue`;

function labStats({ github_users, active_contributors, total_sessions, active_sessions,
  reported_tokens, token_reports, ...progress }) {
  return {
    github_users,
    active_contributors,
    total_sessions,
    active_sessions,
    reported_tokens, // null until the first report
    token_reports,
    tokens_source: "self-reported",
    progress,
  };
}

async function apiSummary({ env }) {
  const [progress, submissions, contributors, feed, leaderboard, lab] = await env.DB.batch([
    env.DB.prepare(
      `SELECT scenario_id, kind, COUNT(*) AS total, SUM(status = 'verified') AS verified,
              SUM(discovered_by IS NOT NULL) AS discoveries,
              SUM(status = 'open' AND EXISTS (SELECT 1 FROM submissions WHERE task_id = tasks.id)) AS waiting
         FROM tasks GROUP BY scenario_id, kind ORDER BY scenario_id, kind`),
    env.DB.prepare("SELECT COUNT(*) AS n FROM submissions"),
    env.DB.prepare("SELECT COUNT(DISTINCT github_id) AS n FROM submissions"),
    env.DB.prepare(
      `SELECT s.id, a.handle, s.task_id, t.kind, t.scenario_id, s.created_at,
              t.status AS task_status,
              CASE WHEN t.status = 'verified' THEN s.state_hash = t.verified_hash END AS matched,
              CASE WHEN t.kind = 'compute'
                   THEN json_extract(t.verified_result_json, '$.phase_label') END AS phase_label
         FROM submissions s JOIN tasks t ON t.id = s.task_id
              JOIN accounts a ON a.github_id = s.github_id ORDER BY s.id DESC LIMIT 30`),
    env.DB.prepare(
      `SELECT a.handle, verified_compute_tasks, verified_evidence_tasks, discoveries, points, updated_at
         FROM leaderboard b JOIN accounts a ON a.github_id = b.github_id
        ORDER BY points DESC, updated_at, a.handle LIMIT 50`),
    env.DB.prepare(LAB_STATS).bind(nowSeconds()),
  ]);
  const totals = { tasks: 0, verified: 0, discoveries: 0 };
  for (const r of progress.results) {
    totals.tasks += r.total;
    totals.verified += r.verified;
    totals.discoveries += r.discoveries;
  }
  return ({
    totals: {
      ...totals,
      submissions: submissions.results[0].n,
      contributors: contributors.results[0].n,
    },
    progress: progress.results,
    live_feed: feed.results.map((r) => ({
      ...r, matched: r.matched === null ? null : Boolean(r.matched),
    })),
    leaderboard: leaderboard.results,
    lab: labStats(lab.results[0]),
  });
}

async function apiPhaseMap({ url, env }) {
  const scenario = url.searchParams.get("scenario") ?? "";
  if (!Object.hasOwn(PHASES, scenario)) {
    throw new HttpError(400, "bad_scenario",
      `scenario must be one of: ${Object.keys(PHASES).join(", ")}`);
  }
  const [verified, waiting] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, params_json, seed, engine_version, verified_hash, verified_at,
              (SELECT handle FROM accounts WHERE github_id = tasks.discovered_by) AS discovered_by,
              json_extract(verified_result_json, '$.phase_label') AS phase_label
         FROM tasks WHERE kind = 'compute' AND status = 'verified' AND scenario_id = ?1 ORDER BY id`,
    ).bind(scenario),
    // Open cells: only how many results arrived, never what they say.
    env.DB.prepare(
      `SELECT t.id AS task_id, COUNT(*) AS results
         FROM tasks t JOIN submissions s ON s.task_id = t.id
        WHERE t.kind = 'compute' AND t.status = 'open' AND t.scenario_id = ?1 GROUP BY t.id ORDER BY t.id`,
    ).bind(scenario),
  ]);
  return ({
    scenario_id: scenario,
    phases: PHASES[scenario],
    points: verified.results.map(({ id, params_json, verified_hash, ...r }) => ({
      task_id: id, params: JSON.parse(params_json), state_hash: verified_hash, ...r,
    })),
    waiting: waiting.results,
  });
}

// ---------------------------------------------------------------------------

// These queries read whole tables, so serve them from Cloudflare's cache. The key
// holds only the known parameter: extra query strings cannot force a miss.
async function cached({ url, env, ctx }, load, param) {
  const seconds = Number(env.PUBLIC_CACHE_SECONDS);
  if (!(seconds > 0)) return json(await load({ url, env }));
  const query = param ? `?${param}=${encodeURIComponent(url.searchParams.get(param) ?? "")}` : "";
  const key = `${url.origin}${url.pathname}${query}`;
  const hit = await caches.default.match(key);
  if (hit) return new Response(hit.body, hit); // cached headers are immutable
  const response = json(await load({ url, env }), 200, { "cache-control": `public, max-age=${seconds}` });
  ctx.waitUntil(caches.default.put(key, response.clone()));
  return response;
}

// path -> [method, access, handler]
//   login:  anonymous sign-in calls, limited per IP address
//   member: needs a Desk token of a GitHub account, limited per account (and loosely per
//           IP address, so guessed tokens cannot cause unlimited database lookups)
//   player: the same, and Google accounts may too
//   judge:  needs the JUDGE_TOKEN secret
//   public: anonymous reads, limited per IP address
//   open:   anonymous, and the handler limits itself
const ROUTES = {
  "/auth/device": ["POST", "login", ({ env }) => authDevice(env)],
  "/auth/token": ["POST", "login", ({ request, env }) => authToken(request, env)],
  "/auth/web": ["GET", "login", ({ env }) => authWebStart(env)],
  "/auth/web/token": ["POST", "login", ({ request, env }) => authWebToken(request, env)],
  "/auth/google": ["GET", "login", ({ env }) => googleStart(env)],
  "/auth/google/token": ["POST", "login", ({ request, env }) => googleToken(request, env)],
  "/auth/me": ["GET", "player", ({ session }) => authMe(session)],
  "/auth/logout": ["POST", "player", ({ env, session }) => authLogout(session, env)],
  "/desk/feedback": ["POST", "open", postFeedback],
  "/desk/next": ["GET", "member", ({ url, env, session }) => deskNext(url, env, session)],
  "/desk/beat": ["POST", "member", ({ url, env, session }) => deskBeat(url, env, session)],
  "/desk/submit": ["POST", "member", ({ request, env, ctx, session }) => deskSubmit(request, env, ctx, session)],
  "/desk/hutter/submit": ["POST", "member", hutterSubmit],
  "/desk/hutter/entry": ["GET", "member", hutterEntry],
  "/desk/report": ["POST", "member", postReport],
  "/desk/report/withdraw": ["POST", "member", withdrawReport],
  "/desk/working": ["POST", "member", postWorking],
  "/desk/working/stop": ["POST", "member", stopWorking],
  "/desk/world/design": ["POST", "player", worldDesign],
  "/desk/world/designs": ["GET", "player", worldDesigns],
  "/judge/hutter/next": ["GET", "judge", judgeNext],
  "/judge/hutter/bundle": ["GET", "judge", judgeBundle],
  "/judge/hutter/verdict": ["POST", "judge", judgeVerdict],
  "/api/hutter": ["GET", "public", (c) => cached(c, hutterSummary)],
  "/api/hutter/bundle": ["GET", "public", hutterBundle],
  "/api/cause": ["GET", "public", (c) => cached(c, causeSummary, "slug")],
  "/api/reports": ["GET", "public", (c) => cached(c, apiReports, "cause")],
  "/api/working": ["GET", "public", (c) => cached(c, apiWorking)],
  "/api/summary": ["GET", "public", (c) => cached(c, apiSummary)],
  "/api/world": ["GET", "public", (c) => cached(c, worldSummary)],
  "/api/world/state": ["GET", "public", (c) => cached(c, worldState)],
  "/api/world/log": ["GET", "public", (c) => cached(c, worldLog, "from")],
  "/api/register": ["GET", "public", (c) => cached(c, apiRegister, "from")],
  "/register": ["GET", "public", (c) => cachedPage(c, registerPage)],
  "/api/phase-map": ["GET", "public", (c) => cached(c, apiPhaseMap, "scenario")],
};

// Paths that end in an id. All are public.
const PAGES = [["/u/", profilePage], ["/entry/", entryPage], ["/report/", reportPage]];

// Pages that exist are served from Cloudflare's cache. The key leaves out the query string.
async function cachedPage(c, render) {
  if (!(Number(c.env.PUBLIC_CACHE_SECONDS) > 0)) return render(c);
  const key = c.url.origin + c.url.pathname;
  const hit = await caches.default.match(key);
  if (hit) return new Response(hit.body, hit);
  const response = await render(c);
  if (response.status === 200) c.ctx.waitUntil(caches.default.put(key, response.clone()));
  return response;
}

function findRoute(path) {
  if (Object.hasOwn(ROUTES, path)) return ROUTES[path];
  const page = PAGES.find(([prefix]) => path.startsWith(prefix));
  return page ? ["GET", "public", (c) => cachedPage(c, page[1])] : null;
}

async function authorize(access, request, env) {
  if (access === "login") await rateLimit(env.LOGIN_LIMITER, clientNetwork(request));
  if (access === "public") await rateLimit(env.PUBLIC_LIMITER, clientNetwork(request));
  if (access !== "member" && access !== "player" && access !== "judge") return null;
  await rateLimit(env.TOKEN_LIMITER, clientNetwork(request));
  if (access === "judge") {
    await requireJudge(request, env);
    return null;
  }
  const session = await requireSession(request, env);
  await rateLimit(env.MEMBER_LIMITER, String(session.github_id));
  if (access === "member" && isGoogle(session.github_id)) {
    throw new HttpError(403, "github_required", "a Google account can only take part in the open world; sign in with GitHub");
  }
  return session;
}

const WAKE_CRON = "*/10 * * * *"; // the same text as in wrangler.jsonc

export default {
  async scheduled(controller, env) {
    if (controller.cron !== WAKE_CRON) {
      await hutterCleanup(env);
      await refreshRecentBadges(env);
      return;
    }
    await wakeJudge(env);
    await record(env); // what a verdict could not add
    await publishSnapshot(env); // the page calls a copy older than 25 minutes late
    await refreshReports(env);
    await refreshWorking(env);
    await advanceWorld(env); // after the rest, so that trouble in the world cannot stop the judge
    await publishWorld(env);
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // The read API is public and may be called from any origin.
    const cors = url.pathname.startsWith("/api/") ? { "access-control-allow-origin": "*" } : {};
    try {
      const route = findRoute(url.pathname);
      if (!route) throw new HttpError(404, "not_found", "no such endpoint");
      const [method, access, handler] = route;
      if (request.method !== method) {
        throw new HttpError(405, "method_not_allowed", `use ${method}`, { allow: method });
      }
      const session = await authorize(access, request, env);
      const response = await handler({ request, url, env, ctx, session });
      for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
      return response;
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.code, message: err.message }, err.status,
          { ...err.headers, ...cors });
      }
      console.error(JSON.stringify({ path: url.pathname, error: String(err?.stack ?? err) }));
      return json({ error: "internal", message: "internal error" }, 500, cors);
    }
  },
};
