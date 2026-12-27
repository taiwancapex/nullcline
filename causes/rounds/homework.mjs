// The classroom version of this cause, /rounds-homework: seven smaller instances cut from the sites, their
// starting plans, and the picture on the page. The published files never change once a class may use them.
//
//   node causes/rounds/homework.mjs     then, in worker/public/rounds-homework:
//   python causes/rounds/homework_zip.py
import { readFileSync, writeFileSync } from "node:fs";
import { measure, metres, parseSites } from "../../worker/public/rounds/engine.js";
import { start } from "./start.mjs";
import { SITES } from "./verify.mjs";

const all = parseSites(readFileSync(new URL("taiwan.txt", SITES), "latin1"));
// id, sites, bases, max_stops, and where the group is centred: the share of all sites that lie further south
const GROUPS = [[1, 60, 2, 6, 0.95], [2, 100, 2, 8, 0.10], [3, 150, 3, 8, 0.50], [4, 200, 3, 10, 0.80], [5, 300, 3, 10, 0.25], [6, 450, 4, 10, 0.65], [7, 700, 4, 14, 0.15]];
const PICTURE = 4;
const byNorth = all.toSorted((a, b) => a[1] - b[1] || a[0] - b[0]);
const instances = [], places = [], sample = [];
let picture = "";
for (const [id, n, bases, max_stops, share] of GROUPS) {
  const centre = byNorth[Math.floor(share * all.length)];
  const sites = all.toSorted((a, b) => metres(a, centre) - metres(b, centre) || a[0] - b[0] || a[1] - b[1]).slice(0, n)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const plan = start(sites, bases, max_stops), found = measure(plan, sites, { bases, max_stops });
  instances.push([id, n, bases, max_stops, found.metres]);
  sites.forEach(([x, y], i) => places.push([id, i + 1, x, y]));
  sample.push([id, `${plan.bases.join(" ")}|${plan.rounds.map((r) => r.join(" ")).join(";")}`]);
  if (id === PICTURE) picture = draw(sites, plan, found.from);
}

function draw(sites, plan, from) {
  const [xs, ys] = [0, 1].map((k) => sites.map((s) => s[k]));
  const left = Math.min(...xs), top = Math.max(...ys), wide = Math.max(...xs) - left, high = top - Math.min(...ys);
  const scale = 580 / Math.max(wide, high);
  const at = (n) => [10 + (sites[n - 1][0] - left) * scale, 10 + (top - sites[n - 1][1]) * scale].map((v) => Math.round(v)).join(" ");
  const loops = plan.bases.map((b, i) => `<path class="way b${i + 1}" d="${plan.rounds.filter((_, r) => from[r] === i).map((r) => `M${at(b)}L${r.map(at).join(" ")}Z`).join("")}"/>`);
  const dots = `<path class="dot" d="${sites.map((_, i) => `M${at(i + 1)}h0`).join("")}"/>`;
  const homes = plan.bases.map((b, i) => { const [x, y] = at(b).split(" "); return `<circle class="home b${i + 1}" cx="${x}" cy="${y}" r="9"/>`; });
  return `<svg class="hw-map" viewBox="0 0 ${Math.round(20 + wide * scale)} ${Math.round(20 + high * scale)}" role="img" aria-label="第 ${PICTURE} 題基準解的路線圖">\n${[...loops, dots, ...homes].join("\n")}\n</svg>`;
}

const OUT = new URL("../../worker/public/rounds-homework/", import.meta.url), PAGE = new URL("../../worker/public/rounds-homework.html", import.meta.url);
const save = (name, head, rows) => writeFileSync(new URL(name, OUT), `${head}\n${rows.map((r) => r.join(",")).join("\n")}\n`);
save("instances.csv", "id,sites,max_bases,max_stops,baseline_metres", instances);
save("sites.csv", "id,site,x,y", places);
save("sample.csv", "id,plan", sample);
const rows = instances.map(([id, n, b, s, m]) => `<tr><td>${id}</td>${[n, b, s, m].map((v) => `<td class="num">${v.toLocaleString("en-US")}</td>`).join("")}</tr>`).join("\n        ");
const between = (text, name, value) => text.replace(new RegExp(`(<!-- ${name} -->)[\\s\\S]*?(<!-- /${name} -->)`), (_, a, b) => `${a}${value}${b}`);
writeFileSync(PAGE, between(between(readFileSync(PAGE, "utf8").replaceAll("\r\n", "\n"), "map", picture), "rows", rows));
