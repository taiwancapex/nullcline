// Draws the pictures on the cards of the front page from this repository's own data, and the open world's from its
// public log. Writes worker/card-pictures.json; seed_hutter.mjs then puts them into index.html. Run by hand:
//   node worker/card_pictures.mjs && node worker/seed_hutter.mjs
// Each picture is a list of [class, path]; style.css colours the classes. A round line cap turns "Mx yh0" into a dot.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { STRASSEN } from "./figures.mjs";
import { BREMNER, primes } from "./public/candidates/check.js";
import { HUNDRED, K4, THIRTEEN } from "./public/candidates/examples.js";
import { COPPERHEAD, parseRle, place, step } from "./public/life/engine.js";
import { measure, parseSites } from "./public/rounds/engine.js";
import { World, sha256 } from "./public/world/engine.js";

const W = 480, H = 96, OUT = new URL("./card-pictures.json", import.meta.url);
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url));
const json = (path) => JSON.parse(read(path));
const r = (n) => Math.round(n * 10) / 10;
const dot = (x, y) => `M${r(x)} ${r(y)}h0`;
const line = (points) => points.map(([x, y], i) => `${i ? "L" : "M"}${r(x)} ${r(y)}`).join("");
const steps = (points) => points.map(([x, y], i) => (i ? `H${r(x)}V${r(y)}` : `M${r(x)} ${r(y)}`)).join("");
async function decoded(cause, blobName, size) {
  const blob = read(`causes/${cause}/baseline/${blobName}`);
  const { instance } = await WebAssembly.instantiate(read(`causes/${cause}/baseline/decoder.wasm`));
  const { memory, alloc, decode } = instance.exports, input = alloc(blob.length);
  new Uint8Array(memory.buffer, input, blob.length).set(blob);
  const start = decode(input, blob.length, size);
  return Buffer.from(memory.buffer.slice(start, start + size));
}

const DRAW = {
  hutter() {
    const { records, goal_bytes: goal } = json("worker/public/hutter/site.json");
    const at = records.map((e) => Date.parse(e.date)), first = at[0], last = at.at(-1);
    const y = (b) => 10 + (76 * (records[0].bytes - b)) / (records[0].bytes - goal);
    const x = (t) => 16 + (420 * (t - first)) / (last - first);
    return ["The smallest tested entries of the Hutter Prize since September 2024, step by step towards 90 MB",
      ["goal", `M0 ${y(goal)}H${W}`], ["line", `${steps(records.map((e, i) => [x(at[i]), y(e.bytes)]))}H${W}`],
      ["dots", records.map((e, i) => dot(x(at[i]), y(e.bytes))).join("")]];
  },
  bestknown() {
    const y = (w) => 9 + w * 6.5, columns = [];
    for (const layer of THIRTEEN) { // comparators of one layer that would overlap stand side by side
      const from = columns.length;
      for (const [a, b] of layer) {
        let c = from;
        while (columns[c]?.some(([p, q]) => a <= q && p <= b)) c++;
        (columns[c] ??= []).push([a, b]);
      }
    }
    const x = (c) => 14 + (c * (W - 28)) / (columns.length - 1), all = columns.flatMap((list, c) => list.map(([a, b]) => [x(c), y(a), y(b)]));
    return ["The smallest known sorting network for 13 values, with 45 comparators, from Bert Dobbelaere's list",
      ["soft", Array.from({ length: 13 }, (_, w) => `M0 ${y(w)}H${W}`).join("")],
      ["line", all.map(([c, a, b]) => `M${r(c)} ${a}V${b}`).join("")], ["dots small", all.map(([c, a, b]) => dot(c, a) + dot(c, b)).join("")]];
  },
  fmm() {
    const S = 15, plus = [], minus = [], none = [];
    STRASSEN.u.forEach((u, i) => [u, STRASSEN.v[i]].forEach((m, k) => m.forEach((c, j) => {
      const x = 32 + i * 66 + (j % 2) * S, y = 20 + k * 41 + Math.floor(j / 2) * S;
      (c > 0 ? plus : c < 0 ? minus : none).push(dot(x, y));
    })));
    return ["Strassen's seven multiplications for 2x2 matrices: which numbers of A, above, and B, below, each one adds or subtracts",
      ["faint big", none.join("")], ["dots big", plus.join("")], ["ink big", minus.join("")]];
  },
  life() {
    let cells = parseRle(COPPERHEAD.rle);
    const all = [...cells].map(place), mid = [0, 1].map((k) => (Math.min(...all.map((p) => p[k])) + Math.max(...all.map((p) => p[k]))) / 2);
    const out = [];
    for (let g = 0; g < 10; g++) {
      if (g % 2 === 0) out.push([...cells].map(place).map(([x, y]) => dot(48 + g * 48 + (y - mid[1]) * 6, 48 + (x - mid[0]) * 6)).join(""));
      cells = step(cells);
    }
    return ["The copperhead, a spaceship of the Game of Life, in five of the ten generations after which its shape is back", ["dots cell", out.join("")]];
  },
  async climate() {
    const { target_bytes: size } = json("causes/climate/tasks/climate-ushcn-1.json");
    const text = (await decoded("climate", "blob.bin", size)).toString("latin1");
    const values = text.split("\n").filter((l) => l.startsWith("USH00381549") && +l.slice(12, 16) >= 1980 && +l.slice(12, 16) < 1992)
      .flatMap((l) => Array.from({ length: 12 }, (_, m) => +l.slice(16 + 9 * m, 22 + 9 * m)));
    if (values.length !== 144 || values.includes(-9999)) throw new Error("a month is missing");
    const low = Math.min(...values), high = Math.max(...values);
    return ["Monthly temperatures of one station in the data, USH00381549, from 1980 to 1991",
      ["line", line(values.map((v, i) => [(i * W) / 143, 86 - (76 * (v - low)) / (high - low)]))]];
  },
  async dna() {
    const { target_bytes: size } = json("causes/dna/tasks/dna-chr21-1.json");
    const start = (await decoded("dna", "blob.bin", size)).toString("latin1", 0, 96);
    const rows = [..."ACGT"].map((letter) => [...start].map((c, i) => (c === letter ? `M${2.5 + i * 5} ${11 + 21 * "ACGT".indexOf(c)}v11` : "")).join(""));
    if (rows.some((d) => !d)) throw new Error("not four letters");
    return ["The first 96 letters of the sequence, one row each for A, C, G and T", ["bars", rows[0] + rows[2]], ["ink bars", rows[1] + rows[3]]];
  },
  async probe() {
    const { target_bytes: size } = json("causes/probe/tasks/probe-exact-1.json"), CH = 384, N = 121, SHOWN = 7;
    const raw = await decoded("probe", "exact.bin", size), at = (t, c) => raw.readInt16LE(2 * (t * CH + c));
    let low = 0, when = 0, where = 0; // the deepest spike
    for (let t = N; t < size / (2 * CH) - N; t++) for (let c = 2 * SHOWN; c < CH - 2 * SHOWN; c++) if (at(t, c) < low) [low, when, where] = [at(t, c), t, c];
    const traces = Array.from({ length: SHOWN }, (_, k) => {
      const c = where + 2 * (k - 3), values = Array.from({ length: N }, (_, i) => at(when - 40 + i, c)), mean = values.reduce((a, b) => a + b) / N;
      const ys = values.map((v) => Math.round(14 + k * 10.5 + ((v - mean) * 42) / low));
      return `M0 ${ys[0]}l${ys.slice(1).map((y, i) => `4 ${y - ys[i]}`).join(" ")}`; // steps of 4 to the right: half the size of whole positions
    });
    return ["Four milliseconds of the recording around its deepest spike, on seven neighbouring channels",
      ["ink thin", traces.filter((_, k) => k !== 3).join("")], ["line", traces[3]]];
  },
  quantize() {
    const raw = read("causes/quantize/data/reference.bin"), f = new DataView(new ArrayBuffer(4)), BINS = 80, WIDE = 0.12, count = new Array(BINS).fill(0);
    for (let i = 0; i < raw.length; i += 2) {
      f.setUint32(0, raw.readUInt16LE(i) * 65536);
      const bin = Math.floor(((f.getFloat32(0) + WIDE) / (2 * WIDE)) * BINS);
      if (bin >= 0 && bin < BINS) count[bin]++;
    }
    const top = Math.max(...count);
    return ["How often each size of weight occurs in the matrix, between -0.12 and 0.12: most are close to zero",
      ["bars", count.map((n, i) => `M${3 + i * 6} 90V${r(90 - Math.max(0.5, (80 * n) / top))}`).join("")]];
  },
  rounds() {
    const sites = parseSites(read("worker/public/rounds/electronics.txt").toString()), plan = json("worker/public/rounds/start-electronics.json");
    const { from } = measure(plan, sites, json("causes/rounds/tasks/rounds-electronics.json"));
    // The piece of the map, 55 km wide and as flat as the card, with the most sites in it
    const wide = 55000, k = W / wide, count = ([w, s]) => sites.filter(([e, n]) => e > w && e < w + wide && n > s && n < s + wide / 5).length;
    let corner = [0, 0], most = 0;
    for (let w = 150000; w < 330000; w += 2500) for (let s = 2420000; s < 2800000; s += 1000) if (count([w, s]) > most) [corner, most] = [[w, s], count([w, s])];
    console.log("rounds: corner", corner, "with", most, "sites");
    const at = (n) => { const [e, s] = sites[n - 1]; return [(e - corner[0]) * k, H - (s - corner[1]) * k]; };
    const inside = ([x, y]) => x > -20 && x < W + 20 && y > -20 && y < H + 20;
    const loops = plan.rounds.map((round, i) => [plan.bases[from[i]], ...round, plan.bases[from[i]]].map(at)).filter((l) => l.some(inside));
    return ["Service rounds of the starting plan, where the sites are densest", ["line thin", loops.map(line).join("")],
      ["ink big", plan.bases.map(at).filter(inside).map((p) => dot(...p)).join("")]];
  },
  sim() {
    const all = Array.from({ length: 200 }, (_, i) => dot(12 + Math.floor(i / 5) * 11.7, 12 + (i % 5) * 18)).join("");
    return ["200 cells of the two maps: filled when two accounts agree, with a ring when one result waits for a second", ["faint cell", all], ["dots cell", "", "sim-fill"], ["ink ring", "", "sim-wait"]]; // home.js fills the last two
  },
  "old-blue"() {
    const { cells, runs } = json("worker/public/old-blue/map.json"), LAST = 40;
    const lines = [2, 4, 6, 10, 20].map((founders) => {
      const { ends } = cells.find((c) => c.load === 7 && c.young === 4 && c.founders === founders);
      return line(Array.from({ length: LAST + 1 }, (_, g) => [(g * W) / LAST, 88 - (78 * (runs - ends.filter((e) => e && e <= g).length)) / runs]));
    });
    return ["How many of 200 simulated populations are left over 40 generations, for 2, 4, 6, 10 and 20 founders with 4 young a pair and a medium load",
      ["soft", "M0 88H480"], ["line", lines.slice(1).join("")], ["goal solid", lines[0]]];
  },
  "fly-brain"() {
    const { runs } = json("worker/public/fly-brain/runs.json");
    const at = (e) => dot(24 + ((e.scale - 0.4) / 0.6) * (W - 48), 84 - (e.fired / 17278) * 70), of = (g) => runs.filter((e) => e.group === g).map(at).join("");
    return ["Neurons that fired in each run, by the model's one free number: few up to 0.55, thousands from 0.6", ["soft", "M0 89H480"],
      ["dots", of("sugar")], ["ink", of("bitter") + of("water")]];
  },
  async world() {
    const site = "https://nullcline.taiwancapex.com";
    let world, last = 0;
    for (let from = 1; !world || world.epoch < last; from = world.epoch + 1) {
      const log = await (await fetch(`${site}/api/world/log?from=${from}`)).json();
      if (!world) { world = new World(log.seed); last = Math.min(log.epoch, 75); }
      if (!log.epochs.length) break;
      for (const e of log.epochs) {
        if (e.epoch > last) break;
        world.step(e.beacon, e.designs);
        if (sha256(world.canonical()) !== e.state_hash) throw new Error(`epoch ${e.epoch} differs`);
      }
    }
    const children = new Map(), order = [];
    for (const s of world.species) children.set(s.parent, [...(children.get(s.parent) ?? []), s]);
    const visit = (s) => { order.push(s.id); for (const c of (children.get(s.id) ?? []).toReversed()) visit(c); };
    for (const s of children.get(null)) visit(s);
    const y = new Map(order.map((id, i) => [id, 4 + (88 * i) / Math.max(1, order.length - 1)])), x = (epoch) => (epoch * W) / last;
    const draw = (list) => list.map((s) => `M${r(x(s.born))} ${r(y.get(s.parent ?? s.id))}V${r(y.get(s.id))}H${r(x(s.died ?? last))}`).join("");
    return [`The family tree of the world trial-1 up to epoch ${last}: lines that reach the right edge are species alive then`,
      ["soft", draw(world.species.filter((s) => s.died !== null))], ["line thin", draw(world.species.filter((s) => s.died === null))]];
  },
  candidates() {
    const p = primes(100), at = (n) => [12 + (n - 1) * 4.6, 88 - (p[n - 1] / p[99]) * 80];
    const through = HUNDRED.map(([a, b]) => {
      const [[x1, y1], [x2, y2]] = [at(a), at(b)], m = (y2 - y1) / (x2 - x1);
      return line([[0, y1 - m * x1], [W, y1 + m * (W - x1)]]);
    });
    return ["The first 100 primes on 15 straight lines, the fewest possible", ["soft", through.join("")], ["dots small", p.map((_, i) => dot(...at(i + 1))).join("")]];
  },
  magic() {
    const s = BREMNER, all = [...s, ...s[0].map((_, j) => s.map((row) => row[j])), s.map((row, i) => row[i]), s.map((row, i) => row[2 - i])];
    const long = 440 / all[0].reduce((a, b) => a + b), parts = [[], [], []];
    all.forEach((row, k) => row.reduce((x, v, i) => { parts[i].push(`M${r(20 + x * long)} ${13 + k * 10}H${r(20 + (x + v) * long)}`); return x + v; }, 0));
    return ["The eight lines of Andrew Bremner's magic square, each as a bar of its three numbers: all eight bars have the same length",
      ["bars", parts[0].join("") + parts[2].join("")], ["ink bars", parts[1].join("")]];
  },
  krenn() {
    const at = (c, v) => [90 + c * 150 + (v % 3 ? 30 : -30), v < 2 ? 18 : 78], edge = (c, [u, v]) => line([at(c, u), at(c, v)]), three = [0, 1, 2];
    return ["Four vertices joined by six edges, drawn three times: each time one colour's pair of edges, which touches every vertex once, stands out",
      ["faint", three.map((c) => K4.filter((e) => e[2] !== c).map((e) => edge(c, e)).join("")).join("")], ["bars", three.map((c) => K4.filter((e) => e[2] === c).map((e) => edge(c, e)).join("")).join("")],
      ["ink", three.map((c) => three.concat(3).map((v) => dot(...at(c, v))).join("")).join("")]];
  },
};

const only = process.argv.slice(2), pictures = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};
for (const [slug, draw] of Object.entries(DRAW)) {
  if (only.length && !only.includes(slug)) continue;
  const [label, ...paths] = await draw();
  pictures[slug] = { label, paths };
  console.log(slug, JSON.stringify(paths).length);
}
writeFileSync(OUT, `${JSON.stringify(pictures, null, 1)}\n`);
