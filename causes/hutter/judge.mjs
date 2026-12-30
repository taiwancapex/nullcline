// Judge: takes pending bundles from the Desk, verifies them and reports back.
//   NULLCLINE_JUDGE_TOKEN=... node causes/hutter/judge.mjs --desk https://...
// Runs until the queue is empty. If it stops halfway, the entry stays pending and the
// next run takes it again; after three such runs the Desk sets it aside as judge_error.
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { verifyApart } from "../fmm/run-verify.mjs";
import { verify as verifyNear } from "../probe/verify.mjs";
import { verify as verifyBounded } from "../quantize/verify.mjs";
import { Rejected, sha256, verify } from "./verify.mjs";

// Runs the check that a task needs. Also used by cli/register.mjs, which repeats old verdicts.
export function check(task, kind, bundle, decoderBytes, limits = {}) {
  if (["scheme", "life", "rounds", "bestknown"].includes(kind)) return verifyApart(task, bundle, { ...limits, kind });
  return (task.max_error !== undefined ? verifyBounded : task.max_difference !== undefined ? verifyNear : verify)(
    task, bundle.subarray(0, decoderBytes), bundle.subarray(decoderBytes));
}

export async function judgeAll(desk, token, log = console.log, limits = {}) {
  const call = async (path, body) => {
    const res = await fetch(new URL(path, desk), {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
      redirect: "error", // never send the token on to another address
    });
    if (res.status === 409) return null; // another judge got there first
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return res;
  };
  for (let judged = 0; ;) {
    const { entry } = await (await call("/judge/hutter/next")).json();
    if (!entry) return judged;
    const res = await call(`/judge/hutter/bundle?entry=${entry.entry_id}`);
    const bundle = Buffer.from(await res.arrayBuffer());
    if (bundle.length !== entry.total_bytes || sha256(bundle) !== entry.bundle_sha256) {
      throw new Error(`entry ${entry.entry_id}: the stored bundle is damaged`);
    }
    let verdict;
    try {
      const { result_json, state_hash } = await check(entry.task, entry.kind, bundle, entry.decoder_bytes, limits);
      verdict = { verdict: "exact", result_json, state_hash };
    } catch (err) {
      if (!(err instanceof Rejected)) throw err; // our own fault, not the submitter's
      verdict = { verdict: "rejected", reason: err.code };
    }
    const reply = await call("/judge/hutter/verdict", { entry_id: entry.entry_id, ...verdict });
    if (!reply) continue;
    judged++;
    log(JSON.stringify({ ...await reply.json(), reason: verdict.reason }));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { desk: { type: "string" } } });
  const token = process.env.NULLCLINE_JUDGE_TOKEN;
  if (!values.desk || !token) {
    console.error("usage: NULLCLINE_JUDGE_TOKEN=... judge.mjs --desk URL");
    process.exit(2);
  }
  const { protocol, hostname } = new URL(values.desk);
  if (protocol !== "https:" && !["127.0.0.1", "localhost"].includes(hostname)) {
    console.error("refusing to send the judge token over plain http");
    process.exit(2);
  }
  console.log(`${await judgeAll(values.desk, token)} entries judged`);
}
