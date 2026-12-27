// Candidate problems: the exact checks, the pictured answers, the page and the command line.
// node --test tests/test_candidates.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AS_OF, BEST, BREMNER, CHECKS, ENIGMAS, circles, hadamard, krenn, lines, magic, primes, sorting } from "../worker/public/candidates/check.js";
import { EXAMPLES, HEXAGON, HUNDRED, K4, POINTS, STARTS, THIRTEEN, paley } from "../worker/public/candidates/examples.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path) => readFileSync(file(path), "utf8");
const flip = (row, i) => row.slice(0, i) + (row[i] === "+" ? "-" : "+") + row.slice(i + 1);

test("hadamard: exact score, compared with plain multiplication", () => {
  for (const q of [3, 7, 11, 19, 23, 31, 83]) assert.equal(hadamard({ rows: paley(q) }).score, 0, q);
  const rows = paley(43);
  rows[5] = flip(rows[5], 9); rows[20] = flip(rows[20], 33); rows[21] = flip(rows[21], 31);
  let score = 0;
  for (let a = 0; a < 44; a++) for (let b = 0; b < a; b++) score += [...rows[a]].reduce((s, x, k) => s + (x === rows[b][k] ? 1 : -1), 0) ** 2;
  assert.ok(score > 0);
  assert.equal(hadamard({ rows }).score, score);
  assert.equal(hadamard({ rows }).solved, false);
  assert.throws(() => hadamard({ rows: ["++", "+"] }), /2 signs/);
  assert.throws(() => hadamard({ rows: ["+0", "++"] }), /signs/);
  assert.throws(() => hadamard({ rows: [] }), /rows/);
  assert.throws(() => hadamard({}), /list/);
});

test("hadamard: the start of order 3452 has the stated score", () => {
  const r = hadamard(STARTS.hadamard());
  assert.deepEqual([r.order, r.score, r.worst, r.record], [BEST.hadamard.order, BEST.hadamard.start, 4, false]);
});

test("primes: every dot has to be covered, and 15 lines are valid for 100", () => {
  assert.deepEqual(primes(10), [2, 3, 5, 7, 11, 13, 17, 19, 23, 29]);
  assert.equal(lines({ n: 100, lines: HUNDRED }).lines, 15);
  for (let i = 0; i < HUNDRED.length; i++) assert.throws(() => lines({ n: 100, lines: HUNDRED.toSpliced(i, 1) }), /no line passes/);
  assert.throws(() => lines({ n: 3, lines: [[1, 1]] }), /two different/);
  assert.throws(() => lines({ n: 3, lines: [[1, 4]] }), /two different/);
  assert.throws(() => lines({ n: 1e9, lines: [] }), /20,000/);
  const start = lines(STARTS.primes());
  assert.deepEqual([start.n, start.lines, start.record], [BEST.primes.n, BEST.primes.start, false]);
  assert.ok(start.lines >= BEST.primes.lines);
});

test("sorting: agrees with sorting every row of zeros and ones", () => {
  const plain = (n, comparators) => {
    for (let x = 0; x < 2 ** n; x++) {
      const v = Array.from({ length: n }, (_, i) => (x >> i) & 1);
      for (const [i, j] of comparators) if (v[i] > v[j]) [v[i], v[j]] = [v[j], v[i]];
      if (v.some((b, i) => i && v[i - 1] > b)) return false;
    }
    return true;
  };
  const says = (n, comparators) => { try { return sorting({ n, comparators }).inputs === 2 ** n; } catch (err) { assert.match(err.message, /unsorted/); return false; } };
  const bubble = (n) => Array.from({ length: n }, (_, k) => Array.from({ length: n - 1 - k }, (_, i) => [i, i + 1])).flat();
  for (let n = 2; n <= 8; n++) {
    assert.ok(says(n, bubble(n)), n);
    for (let k = 0; k < bubble(n).length; k++) assert.equal(says(n, bubble(n).toSpliced(k, 1)), plain(n, bubble(n).toSpliced(k, 1)), `${n} ${k}`);
  }
  const best = THIRTEEN.flat(), r = sorting({ n: 13, comparators: best });
  assert.deepEqual([r.size, r.depth, r.record], [BEST.sorting[13][0], 10, false]);
  for (let k = 0; k < best.length; k++) assert.equal(says(13, best.toSpliced(k, 1)), false, k);
  assert.ok(says(20, bubble(20)));
  assert.throws(() => sorting({ n: 3, comparators: [[1, 0]] }), /i < j/);
  assert.throws(() => sorting({ n: 21, comparators: [] }), /2 to 20/);
});

test("circles: the radius is rounded down and a tie is no record", () => {
  assert.equal(circles({ points: [[0, 0], [1e15, 0], [0, 1e15], [1e15, 1e15]] }).radius, 0.25e15);
  const r = circles({ points: POINTS });
  assert.equal(r.n, 37);
  assert.ok(r.radius < BEST.circles[37] * 1000 && r.radius > BEST.circles[37] * 998 && !r.record);
  // 36 on a grid is the proven best, 1/12, and not on the list
  const grid = (k) => Array.from({ length: k * k }, (_, i) => [Math.floor((i % k) * 1e15 / (k - 1)), Math.floor(Math.floor(i / k) * 1e15 / (k - 1))]);
  assert.ok(Math.abs(circles({ points: grid(6) }).radius - 1e15 / 12) < 3);
  assert.equal(circles({ points: grid(6) }).record, false);
  assert.ok(circles({ points: grid(7) }).radius < BEST.circles[49] * 1000);
  assert.throws(() => circles({ points: [[1, 1], [1, 1]] }), /same/);
  assert.throws(() => circles({ points: [[0.5, 1], [1, 1]] }), /whole/);
  assert.throws(() => circles({ points: [[-1, 1], [1, 1]] }), /whole/);
});

test("magic: Bremner's square in any position or size is known, and lines are counted", () => {
  const r = magic({ enigma: "1", rows: BREMNER });
  assert.deepEqual([r.lines, r.of, r.squares, r.known, r.solved], [8, 8, 7, true, false]);
  const turned = BREMNER[0].map((_, j) => BREMNER.map((row) => row[j]).reverse()).map((row) => row.map((x) => String(BigInt(x) * 49n)));
  assert.deepEqual([magic({ enigma: 1, rows: turned }).known, magic({ enigma: 1, rows: turned }).squares], [true, 7]);
  const shu = [[2, 7, 6], [9, 5, 1], [4, 3, 8]];
  assert.deepEqual(Object.values(magic({ enigma: 1, rows: shu })).slice(2, 6), [8, 8, 3, false]);
  assert.equal(magic({ enigma: 3, rows: [[1, 8, 27], [64, 125, 216], [343, 512, 729]] }).of, 6);
  const swapped = [[2, 7, 6], [9, 5, 1], [8, 3, 4]]; // two columns and both diagonals break
  assert.equal(magic({ enigma: 1, rows: swapped }).lines, 4);
  // A 5 by 5 square with one sum is not enough for the bimagic and add-mult enigmas
  const five = Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (_, j) => 5 * ((i + 2 * j) % 5) + ((2 * i + j) % 5) + 1));
  assert.equal(magic({ enigma: "4a", rows: five.map((row) => row.map((x) => x ** 3)) }).solved, false);
  for (const e of ["2", "6"]) { const t = magic({ enigma: e, rows: five }); assert.ok(t.lines < t.of && !t.solved, e); }
  assert.equal(new Set(Object.values(ENIGMAS).map((e) => e.euros)).size, 2);
  assert.equal(Object.values(ENIGMAS).reduce((s, e) => s + e.euros, 0), BEST.magic.euros);
  assert.equal(Object.keys(ENIGMAS).length, BEST.magic.open);
  assert.throws(() => magic({ enigma: "5", rows: shu }), /one of/);
  assert.throws(() => magic({ enigma: "3", rows: shu }), /cube/);
  assert.throws(() => magic({ enigma: "1", rows: [[1, 1, 2], [3, 4, 5], [6, 7, 8]] }), /distinct/);
  assert.throws(() => magic({ enigma: "1", rows: [[0, 1, 2], [3, 4, 5], [6, 7, 8]] }), /positive/);
  assert.throws(() => magic({ enigma: "1", rows: [[1.5, 1, 2], [3, 4, 5], [6, 7, 8]] }), /whole/);
  assert.throws(() => magic({ enigma: "4", rows: shu }), /4 numbers/);
  assert.equal(magic({ enigma: "4", rows: [[1, 8, 27, 64], [125, 216, 343, 512], [729, 1000, 1331, 1728], [2197, 2744, 3375, String(16n ** 3n * 10n ** 60n)]] }).solved, false);
});

test("krenn: agrees with listing every perfect matching, over the Gaussian integers", () => {
  const naive = (n, edges) => { // colouring -> [real, imaginary]
    const out = new Map();
    const go = (left, key, w) => {
      if (!left.length) { const k = key.join(""), o = out.get(k) ?? [0n, 0n]; out.set(k, [o[0] + w[0], o[1] + w[1]]); return; }
      for (const [u, v, cu, cv, [x, y]] of edges) for (const [a, b, ca, cb] of [[u, v, cu, cv], [v, u, cv, cu]]) {
        if (a !== left[0] || !left.includes(b)) continue;
        const next = key.slice(); next[a] = ca; next[b] = cb;
        go(left.filter((t) => t !== a && t !== b), next, [w[0] * BigInt(x) - w[1] * BigInt(y), w[0] * BigInt(y) + w[1] * BigInt(x)]);
      }
    };
    go([...Array(n).keys()], Array(n).fill(0), [1n, 0n]);
    return out;
  };
  let seed = 7;
  const random = (m) => (seed = (seed * 1103515245 + 12345) % 2147483648) % m;
  for (let t = 0; t < 200; t++) {
    const n = [4, 6][random(2)], k = 1 + random(3), edges = [];
    for (let e = 4 + random(14); e > 0; e--) { const u = random(n), v = (u + 1 + random(n - 1)) % n; edges.push([u, v, random(k), random(k), [random(5) - 2, random(5) - 2]]); }
    let leaks = 0, d = 0;
    for (const [key, [x, y]] of naive(n, edges)) if (x || y) { if (new Set(key).size === 1) d++; else leaks++; }
    const r = krenn({ n, field: [1, 0, 1], edges });
    assert.deepEqual([r.leaks, r.d], [leaks, d], JSON.stringify(edges));
  }
});

test("krenn: the pictured graphs, cancelling weights, fields and the record", () => {
  assert.deepEqual(Object.values(krenn({ n: 4, edges: K4 })), [4, 3, 3, 0, 3, true, false]);
  assert.deepEqual([krenn({ n: 6, edges: HEXAGON }).d, krenn({ n: 6, edges: HEXAGON }).ghz], [2, true]);
  const leak = [...HEXAGON, [0, 1, 1, 0, 1]];
  assert.equal(krenn({ n: 6, edges: leak }).leaks, 1);
  assert.equal(krenn({ n: 6, edges: [...leak, [0, 1, 1, 0, -1]] }).leaks, 0); // destructive interference
  // i * i = -1 cancels a weight of 1, and 1 + i is not 0
  assert.equal(krenn({ n: 6, field: [1, 0, 1], edges: [...leak, [1, 0, 0, 1, [0, 1]], [2, 3, 0, 0, [0, 1]], [4, 5, 0, 0, 1], [1, 2, 1, 1, 1], [3, 4, 1, 1, 1], [5, 0, 1, 1, 1]] }).leaks, 1);
  const twice = HEXAGON.map((e) => (e[2] === 0 ? [...e.slice(0, 4), [1, 1]] : e));
  assert.equal(krenn({ n: 6, field: [1, 0, 1], edges: twice }).d, 2);
  assert.equal(krenn({ n: 6, field: [-1, 0, 1], edges: twice }).d, 1); // x = -1 is a root of x^2 - 1
  const r = krenn({ n: 6, field: [1, 0, 1], edges: STARTS.krenn().edges });
  assert.deepEqual([r.d, r.record, BEST.krenn.n, BEST.krenn.d], [2, false, 6, 3]);
  assert.throws(() => krenn({ n: 5, edges: K4 }), /2, 4, 6 or 8/);
  assert.throws(() => krenn({ n: 4, field: [1, 0, 2], edges: K4 }), /last one is 1/);
  assert.throws(() => krenn({ n: 4, edges: [[0, 0, 0, 0, 1]] }), /two vertices/);
  assert.throws(() => krenn({ n: 4, edges: [[0, 1, 6, 0, 1]] }), /colours/);
  assert.throws(() => krenn({ n: 4, edges: [[0, 1, 0, 0, [1, 2]]] }), /1 to 1 coefficients/);
});

test("the page and the guide state the numbers that the checks compare with", () => {
  const html = read("worker/public/candidates.html"), app = read("worker/public/candidates/app.js"), guide = read("worker/public/candidates/join.txt");
  const ids = new Set([...html.matchAll(/ id="([\w-]+)"/g)].map((m) => m[1])), n = (x) => x.toLocaleString("en-US");
  for (const key of Object.keys(CHECKS)) for (const part of ["", "-plate", "-checked"]) assert.ok(ids.has(key + part), key + part);
  for (const [, id] of app.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(ids.has(id), id);
  assert.match(html, /cannot send entries/);
  assert.match(guide, /take no entries yet/);
  for (const text of [html, guide]) assert.ok(text.includes("/life")); // it was a candidate and is open now
  const date = new Date(AS_OF).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  for (const text of [html, guide]) for (const wanted of [date, `${BEST.primes.start} lines`, String(BEST.primes.lines), n(BEST.primes.proven),
    "45", `0.0${BEST.circles[37]}`]) assert.ok(text.includes(wanted), wanted);
  assert.ok(html.includes(`order ${BEST.hadamard.order}`) && html.includes(n(BEST.hadamard.order * (BEST.hadamard.order - 1) / 2)));
  assert.ok(guide.includes(n(BEST.hadamard.order)) && guide.includes(n(BEST.hadamard.start)));
  for (const [text, euro] of [[html, "&euro;"], [guide, "EUR "]]) for (const sum of [BEST.magic.euros, BEST.krenn.euros]) assert.ok(text.includes(euro + n(sum)), euro + sum);
  // The problems with prizes stand apart, on the page and on the front page
  const part = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from))), front = part(read("worker/public/index.html"), 'id="prizes"', "Public records");
  assert.deepEqual([...part(html, 'id="prizes"', "</section>").matchAll(/specimen" id="(\w+)"/g)].map((m) => m[1]), ["magic", "krenn"]);
  for (const wanted of ["/hutter", "/candidates#magic", "/candidates#krenn", `&euro;${n(BEST.magic.euros)}`, `&euro;${n(BEST.krenn.euros)}`]) assert.ok(front.includes(wanted), wanted);
  const flat = guide.replace(/\s+/g, " ");
  for (const [wires, [size]] of Object.entries(BEST.sorting)) assert.match(flat, new RegExp(`${size} for ${wires}\\b`));
});

test("the command line prints and checks, and refuses nonsense", () => {
  const cli = (...args) => spawnSync(process.execPath, [file("cli/candidates.mjs"), ...args], { encoding: "utf8" });
  const dir = mkdtempSync(join(tmpdir(), "candidates-")), path = join(dir, "a.json");
  try {
    assert.match(cli("list").stdout, new RegExp(AS_OF));
    for (const key of Object.keys(EXAMPLES)) {
      writeFileSync(path, cli("example", key).stdout);
      const r = JSON.parse(cli("check", key, path).stdout);
      assert.ok(r.valid && r.problem === key && !r.record, key);
    }
    writeFileSync(path, `\ufeff${cli("example", "sorting").stdout}`, "utf16le");
    assert.match(cli("check", "sorting", path).stdout, /"valid": true/);
    writeFileSync(path, "{");
    for (const args of [["check", "sorting", path], ["check", "sorting", join(dir, "none")], ["check", "sorting"], ["check", "constructor", path], ["x"], []]) {
      const r = cli(...args);
      assert.equal(r.status, 1, args.join(" "));
      assert.ok(r.stderr && !/ {4}at /.test(r.stderr), r.stderr);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
