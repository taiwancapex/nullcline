// Takes a GitHub account out of the Desk's records when its owner asks. Prints SQL and sends nothing:
//   node forget_account.mjs 12345 > forget.sql
// The number is the account's permanent GitHub id. DEPLOY.md, "Take an account out", has the steps around it.
//
// What the account did stays, under a stand-in that does not lead back to it, because later entries build on it.
// The register stays as it is: without the key in register_keys, nobody can work out whom a line names.
import { fileURLToPath } from "node:url";

const STAND_IN = 7_000_000_000_000_000; // above every GitHub id and below Google's (src/google.js)

export function forgetSql(githubId, now = Math.floor(Date.now() / 1000)) {
  if (!Number.isSafeInteger(githubId) || githubId < 1 || githubId >= STAND_IN) throw new Error("the id must be a GitHub account's number");
  const id = githubId, to = STAND_IN + now;
  const move = (table, column = "github_id") => `UPDATE ${table} SET ${column} = ${to} WHERE ${column} = ${id};`;
  return `${[
    `INSERT INTO accounts (github_id, handle, created_at) SELECT ${to}, 'removed:${now}', ${now} FROM accounts WHERE github_id = ${id};`,
    `DELETE FROM register_keys WHERE n IN (SELECT r.n FROM register r JOIN hutter_entries e ON e.id = r.entry_id WHERE e.github_id = ${id});`,
    // These links usually hold the login.
    `UPDATE hutter_entries SET source_url = '' WHERE github_id = ${id};`,
    `UPDATE reports SET script_url = NULL WHERE github_id = ${id};`,
    `UPDATE dead_ends SET handle = 'removed:${now}' WHERE github_id = ${id};`,
    ...["sessions", "leases", "working", "report_posts"].map((table) => `DELETE FROM ${table} WHERE github_id = ${id};`),
    ...["submissions", "leaderboard", "hutter_entries", "hutter_idea_uses", "dead_ends", "reports"].map((table) => move(table)),
    move("tasks", "discovered_by"),
    // The hashes of the open world's epochs hold the number, so a designer's row stays, without the login.
    `UPDATE accounts SET handle = 'renamed:' || github_id WHERE github_id = ${id};`,
    `DELETE FROM accounts WHERE github_id = ${id} AND NOT EXISTS (SELECT 1 FROM world_designs WHERE github_id = ${id})
  AND NOT EXISTS (SELECT 1 FROM world_species WHERE github_id = ${id});`,
  ].join("\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(forgetSql(Number(process.argv[2])));
  } catch (err) {
    console.error(`usage: node forget_account.mjs GITHUB_ID (${err.message})`);
    process.exitCode = 2;
  }
}
