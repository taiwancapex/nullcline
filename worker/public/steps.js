// The best result of each task over time, as steps down from where it started. Every step is an
// accepted entry and links to its record, so the picture changes only when the judge accepts one.
import { bytes, el, now, onEnter, svg, utc, when } from "/common.js";
import { account } from "/holder.js";

const km = (metres) => `${(metres / 1000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;

// Where a task started, what an entry reached, and how to say it.
function measure(kind, task, own) {
  if (kind === "scheme") {
    // Fewer multiplications count first. Additions are drawn while no entry has saved a multiplication.
    return own.some((h) => h.rank < task.baseline_rank) || task.baseline_additions == null
      ? { start: task.baseline_rank, of: (h) => h.rank, say: (n) => `${bytes(n)} multiplications` }
      : { start: task.baseline_additions, of: (h) => h.additions, say: (n) => `${bytes(n)} additions` };
  }
  if (kind === "life") return { start: task.baseline_cells, of: (h) => h.cells, say: (n) => `${bytes(n)} cells` };
  if (kind === "rounds") return { start: task.baseline_metres, of: (h) => h.metres, say: km };
  if (kind === "bestknown") { // drawn as steps down, so a score that grows is turned round
    const sign = task.goal === "max" ? -1 : 1;
    return { start: sign * task.baseline, of: (h) => sign * h.score, say: (n) => `${bytes(sign * n)} ${task.unit}s` };
  }
  return { start: task.baseline_bytes, of: (h) => h.total_bytes, say: (n) => `${bytes(n)} bytes` };
}

function figure(kind, task, own, width) {
  const { start, of, say } = measure(kind, task, own);
  const W = Math.max(width - 32, 240), H = 170, left = 14, right = 14, top = 26, bottom = 30;
  const last = own.at(-1), low = Math.min(...own.map(of)), span = Math.max(start - low, 1);
  const t0 = own[0].judged_at, t1 = Math.max(now(), t0 + 3600), from = t0 - (t1 - t0) * 0.12;
  const x = (t) => left + ((t - from) / (t1 - from)) * (W - left - right);
  const y = (v) => top + ((start - v) / span) * (H - top - bottom);
  const steps = `${own.length} ${own.length === 1 ? "step" : "steps"}`;
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "group",
    "aria-label": `${task.id}: from ${say(start)} to ${say(of(last))} in ${steps}` });
  chart.append(
    svg("line", { class: "grid", x1: left, x2: W - right, y1: y(start), y2: y(start) }),
    svg("text", { x: left, y: y(start) - 8 }, `Start: ${say(start)}`),
    svg("text", { x: x(t0), y: H - 8, "text-anchor": "middle" }, utc(t0).slice(0, 10)),
    svg("text", { x: W - right, y: H - 8, "text-anchor": "end" }, "now"));
  let path = `M${left} ${y(start)}`;
  for (const h of own) path += `H${x(h.judged_at)}V${y(of(h))}`;
  chart.append(svg("path", { class: "path", pathLength: 1, d: `${path}H${W - right}` }));
  for (const h of own) {
    const link = svg("a", { href: `/entry/${h.entry_id}`, "aria-label": `Entry ${h.entry_id} by @${h.handle}: ${say(of(h))}` });
    link.append(svg("circle", { class: "hit", cx: x(h.judged_at), cy: y(of(h)), r: 13 }),
      svg("circle", { cx: x(h.judged_at), cy: y(of(h)), r: 6 }),
      svg("title", {}, `@${h.handle}, ${say(of(h))}, ${utc(h.judged_at)} UTC`));
    chart.append(link);
  }
  const box = el("figure", { className: "chart" }, chart, el("figcaption", {},
    el("b", { textContent: task.id }), `: from ${say(start)} to ${say(of(last))} in ${steps}. Latest by `, account(last.handle), ", ",
    when(last.judged_at), ". ", el("a", { href: `/entry/${last.entry_id}`, textContent: "See the record" })));
  onEnter(box);
  return box;
}

// `history` holds the accepted entries of every task, oldest first.
export function showSteps(box, kind, tasks, history) {
  const main = tasks.filter((t) => !t.warmup);
  const drawn = main.map((task) => [task, history.filter((h) => h.task_id === task.id)]).filter(([, own]) => own.length);
  const key = `${box.clientWidth} ${history.map((h) => h.entry_id).join(" ")}`;
  if (box.dataset.key === key) return; // nothing new: drawing again would start the motion again
  box.dataset.key = key;
  const still = main.length - drawn.length;
  const rest = !drawn.length ? "Nobody has beaten a starting score yet. The first accepted entry draws the first step here."
    : still ? `${bytes(still)} ${still === 1 ? "task stands" : "tasks stand"} at the starting score, so ${still === 1 ? "it has" : "they have"} no picture yet.` : "";
  box.replaceChildren(...drawn.map(([task, own]) => figure(kind, task, own, box.clientWidth)),
    ...(rest ? [el("p", { className: "soft", textContent: rest })] : []));
}
