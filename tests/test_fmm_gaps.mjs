// The rank table reader and the three constructions of causes/fmm/gaps.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { derivable, gaps, parseRanks } from "../causes/fmm/gaps.mjs";

const HEAD = "|   Format   | `ZT` rank | `Z` rank | `Q` rank |        ω        |\n|:-:|:-:|:-:|:-:|:-:|\n";
const row = (f, zt, z, q) => `|  \`${f}\`   |    ${zt}     |    ${z}    |    ${q}    |   2.8   |`;
// Ranks that are true for these formats, padded to the 10 rows the reader asks for.
const TRUE = [["2x2x2", 7, 7, 7], ["2x2x3", 11, 11, 11], ["2x2x4", 14, 14, 14], ["2x3x3", 15, 15, 15], ["2x2x5", 18, 18, 18],
  ["2x2x6", 21, 21, 21], ["3x3x3", 23, 23, 23], ["2x4x4", 26, 26, 26], ["4x4x4", 49, 49, 48], ["2x4x5", 33, 33, 32]];
const md = (rows) => HEAD + rows.map((r) => row(...r)).join("\n") + "\n";

test("reads the table and sorts formats", () => {
  const t = parseRanks(md([...TRUE.slice(0, 9), ["5x4x2", 33, 33, 32]]));
  assert.equal(t.size, 10);
  assert.deepEqual(t.get("2x4x5"), { n: [2, 4, 5], ZT: 33, Z: 33, Q: 32 });
});

test("refuses a table it cannot read, and a format twice", () => {
  assert.throws(() => parseRanks("| nothing |"), /fewer than 10/);
  assert.throws(() => parseRanks(md([...TRUE, ["4x2x2", 14, 14, 14]])), /twice/);
});

test("a consistent table lowers nothing", () => {
  assert.deepEqual(derivable(parseRanks(md(TRUE)), "ZT"), []);
});

test("sum, delete and product, each found and named", () => {
  const sum = TRUE.map((r) => (r[0] === "2x2x5" ? ["2x2x5", 19, 19, 19] : r));
  // <1,2,2> needs no scheme: its rank is 4, and 4 + 14 is the first sum that gives 18.
  assert.deepEqual(derivable(parseRanks(md(sum)), "ZT"),
    [{ format: "2x2x5", ring: "ZT", table: 19, derived: 18, how: "sum", from: ["1x2x2", "2x2x4"] }]);
  // Sums give 17 for 2x3x3 (6 + 11), not its true 15: the reader claims only what it can build.
  const low = TRUE.map((r) => (r[0] === "2x3x3" ? ["2x3x3", 17, 17, 17] : r));
  assert.deepEqual(derivable(parseRanks(md(low)), "ZT"), []);
  const prod = TRUE.map((r) => (r[0] === "4x4x4" ? ["4x4x4", 50, 50, 48] : r));
  assert.deepEqual(derivable(parseRanks(md(prod)), "ZT"),
    [{ format: "4x4x4", ring: "ZT", table: 50, derived: 49, how: "product", from: ["2x2x2", "2x2x2"] }]);
  // Not a true rank: a larger format listed below what sums give for the smaller one.
  const up = TRUE.map((r) => (r[0] === "2x2x6" ? ["2x2x6", 16, 16, 16] : r));
  assert.deepEqual(derivable(parseRanks(md(up)), "ZT"),
    [{ format: "2x2x5", ring: "ZT", table: 18, derived: 16, how: "delete", from: ["2x2x6"] },
      // and a chain: two of those side by side
      { format: "2x4x5", ring: "ZT", table: 33, derived: 32, how: "sum", from: ["2x2x5", "2x2x5"] }]);
});

test("rings stay apart", () => {
  const t = TRUE.map((r) => (r[0] === "2x2x5" ? ["2x2x5", 18, 18, 19] : r));
  assert.deepEqual(derivable(parseRanks(md(t)), "ZT"), []);
  assert.equal(derivable(parseRanks(md(t)), "Q")[0].format, "2x2x5");
  assert.throws(() => derivable(parseRanks(md(TRUE)), "R"), /ring/);
});

test("gaps between ZT and the other rings", () => {
  const g = gaps(parseRanks(md(TRUE)));
  assert.deepEqual(g.map((x) => x.format), ["2x4x5", "4x4x4"]);
  assert.deepEqual(g[0], { format: "2x4x5", ZT: 33, Z: 33, Q: 32, to_Z: 0, to_Q: 1 });
});
