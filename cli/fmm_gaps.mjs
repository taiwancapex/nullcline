#!/usr/bin/env node
// What the rank table of Perminov's catalogue already allows, and where ternary schemes trail.
//
//   node cli/fmm_gaps.mjs                       # reads docs/ranks.md of the catalogue's master on GitHub
//   node cli/fmm_gaps.mjs --ranks docs/ranks.md # a local copy, e.g. in a clone of the catalogue
//   node cli/fmm_gaps.mjs --ring Z --json
//
// Exit code 0 when the table lowers none of its own ranks, 3 when it does (so that a scheduled job can
// tell the two apart), 1 on errors. No dependencies; Node 18 or later.
import { readFileSync } from "node:fs";
import { derivable, gaps, parseRanks, RINGS } from "../causes/fmm/gaps.mjs";

const URL_RANKS = "https://raw.githubusercontent.com/dronperminov/FastMatrixMultiplication/master/docs/ranks.md";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args[i + 1];
};
if (args.includes("--help")) {
  console.log("usage: node cli/fmm_gaps.mjs [--ranks PATH] [--ring ZT|Z|Q|all] [--top N] [--json]");
  process.exit(0);
}
const ringArg = opt("--ring", "all");
const rings = ringArg === "all" ? RINGS : [ringArg];
if (!rings.every((r) => RINGS.includes(r))) {
  console.error(`--ring must be one of ${RINGS.join(", ")} or all`);
  process.exit(1);
}
const top = Number(opt("--top", 20));

const path = opt("--ranks");
let md;
try {
  md = path ? readFileSync(path, "utf8") : await (await fetch(URL_RANKS)).text();
} catch (e) {
  console.error(`could not read ${path ?? URL_RANKS}: ${e.message}`);
  process.exit(1);
}
const table = parseRanks(md);
const found = rings.flatMap((r) => derivable(table, r));
const behind = gaps(table);

if (args.includes("--json")) {
  console.log(JSON.stringify({ source: path ?? URL_RANKS, formats: table.size, derivable: found, gaps: behind }, null, 1));
} else {
  console.log(`${table.size} formats read from ${path ?? URL_RANKS}.\n`);
  if (found.length) {
    console.log(`Ranks the table lowers by itself (${found.length}):\n`);
    console.log("| Format | Ring | In the table | From the table | How | From |\n|---|---|---:|---:|---|---|");
    for (const f of found) console.log(`| ${f.format} | ${f.ring} | ${f.table} | ${f.derived} | ${f.how} | ${f.from.join(", ")} |`);
  } else {
    console.log(`No rank over ${rings.join(", ")} is lowered by sums, products or deleted rows of other formats in the table.`);
  }
  const toZ = behind.filter((g) => g.to_Z > 0).length;
  const sum = behind.reduce((s, g) => s + g.to_Q, 0);
  console.log(`\nZT is above Q in ${behind.filter((g) => g.to_Q > 0).length} formats (${sum} multiplications in all), above Z in ${toZ}.`);
  console.log(`Largest gaps to Q, first ${Math.min(top, behind.length)}:\n`);
  console.log("| Format | ZT | Z | Q |\n|---|---:|---:|---:|");
  for (const g of behind.slice(0, top)) console.log(`| ${g.format} | ${g.ZT} | ${g.Z} | ${g.Q} |`);
}
process.exit(found.length ? 3 : 0);
