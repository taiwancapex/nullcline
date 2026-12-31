// Checks the register of accepted entries (https://nullcline.taiwancapex.com/register) without trusting the Desk.
//   node cli/register.mjs                       the chain of hashes, from line 1 to the newest
//   node cli/register.mjs --keep register.json  the same, compared with the copy you kept, which is then brought up to date
//   node cli/register.mjs --entry 12            also downloads entry 12 and runs its check again here
//   node cli/register.mjs --all                 also does that for every entry; some take minutes
// It needs no account and sends nothing. Exit code 1 means that something does not agree.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { check } from "../causes/hutter/judge.mjs";
import { Rejected } from "../causes/hutter/verify.mjs";

const CAUSES = fileURLToPath(new URL("../causes", import.meta.url));
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
class Mismatch extends Error {}

// Every line has to hash to its own hash, name the hash before it, and be numbered without a gap.
export function checkChain(lines) {
  let prev = "0".repeat(64);
  return lines.map(({ line, hash }, i) => {
    const n = i + 1;
    if (sha256(line) !== hash) throw new Mismatch(`line ${n} does not have the sha256 that the register gives for it`);
    const row = JSON.parse(line);
    if (row.n !== n || row.prev !== prev) throw new Mismatch(`line ${n} does not follow the line before it`);
    prev = hash;
    return row;
  });
}

// A line names its sender as sha256(key:number). Both are published next to it, unless the account was taken out.
export function checkSenders(lines, rows) {
  rows.forEach((row, i) => {
    const { key, github_id: id } = lines[i];
    if (key && sha256(`${key}:${id}`) !== row.sender) throw new Mismatch(`line ${row.n} was not written for GitHub account ${id}`);
  });
  return lines.filter((l) => !l.key).length;
}

// The kept copy has to be the beginning of the register, line for line.
export function compare(kept, lines) {
  kept.forEach(({ line, hash }, i) => {
    if (!lines[i]) throw new Mismatch(`your copy has ${kept.length} lines, but the register has only ${lines.length}`);
    if (lines[i].hash !== hash || lines[i].line !== line) throw new Mismatch(`line ${i + 1} is not the one in your copy`);
  });
}

async function get(url) {
  for (let tries = 0; ; tries++) {
    const res = await fetch(url);
    if (res.ok) return res;
    if (res.status !== 429 || tries === 5) throw new Error(`${url}: ${res.status}`);
    await sleep(60_000); // the Desk's limit is per minute
  }
}

export async function download(desk) {
  const lines = [];
  for (;;) {
    const part = await (await get(new URL(`/api/register?from=${lines.length + 1}`, desk))).json();
    lines.push(...part.lines);
    if (part.lines.length < part.page_size) return lines;
  }
}

// The task comes from this clone, not from the Desk. Its folder says which kind of cause it belongs to.
function findTask(id, given) {
  const file = given ?? readdirSync(CAUSES).map((c) => join(CAUSES, c, "tasks", `${id}.json`)).find((f) => existsSync(f));
  if (!file) throw new Error(`this clone has no task ${id}; run git pull`);
  const cause = join(dirname(dirname(resolve(file))), "cause.json");
  return { task: JSON.parse(readFileSync(file, "utf8")), kind: (existsSync(cause) && JSON.parse(readFileSync(cause, "utf8")).kind) || "bundle" };
}

async function repeat(desk, row, given) {
  const { task, kind } = findTask(row.task_id, given);
  const file = Buffer.from(await (await get(new URL(`/api/hutter/bundle?entry=${row.entry_id}`, desk))).arrayBuffer());
  if (sha256(file) !== row.bundle_sha256) throw new Mismatch(`entry ${row.entry_id}: the file is not the one in the register`);
  let result;
  try {
    result = await check(task, kind, file, row.decoder_bytes);
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    throw new Mismatch(`entry ${row.entry_id}: the check refuses the file (${err.code})`);
  }
  if (result.state_hash !== row.result_sha256) {
    throw new Mismatch(`entry ${row.entry_id}: the result here has the sha256 ${result.state_hash}, the register has ${row.result_sha256}. A newer version of the check also changes it, because the result names the version`);
  }
}

async function main() {
  const { values: v } = parseArgs({ options: {
    desk: { type: "string", default: "https://nullcline.taiwancapex.com" }, keep: { type: "string" },
    entry: { type: "string" }, all: { type: "boolean" }, task: { type: "string" }, // --task FILE: a task that is not in causes/
  } });
  const lines = await download(v.desk);
  const rows = checkChain(lines), removed = checkSenders(lines, rows);
  console.log(rows.length ? `The chain is complete: ${rows.length} line(s), newest ${lines.at(-1).hash}` : "The register has no lines yet.");
  if (removed) console.log(`${removed} line(s) no longer say who sent the entry, because the account was taken out.`);
  if (v.keep) {
    if (existsSync(v.keep)) {
      const kept = JSON.parse(readFileSync(v.keep, "utf8")).lines;
      compare(kept, lines);
      console.log(`All ${kept.length} line(s) of your copy are unchanged, ${lines.length - kept.length} new.`);
    }
    // Without keys and account numbers, so that a copy names nobody who is taken out later.
    writeFileSync(`${v.keep}.part`, `${JSON.stringify({ lines: lines.map(({ line, hash }) => ({ line, hash })) }, null, 1)}\n`);
    renameSync(`${v.keep}.part`, v.keep); // so that a run that is stopped cannot damage the copy
    console.log(`Your copy is in ${v.keep}.`);
  }
  const wanted = v.all ? rows : rows.filter((r) => String(r.entry_id) === v.entry);
  if (v.entry && !wanted.length) throw new Error(`entry ${v.entry} is not in the register`);
  let bad = 0;
  for (const row of wanted) {
    try {
      await repeat(v.desk, row, v.task);
      console.log(`Entry ${row.entry_id} (${row.task_id}): the same result here.`);
    } catch (err) {
      bad++; // with --all the others are still worth checking
      console.error(err.message);
    }
  }
  if (bad) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
