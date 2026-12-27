// Draws the front: tried ground on the left, open ground on the right, and between them one line that runs
// through the end of every line of work. Reports push it forward as they arrive. The page of a cause shows
// its own part, /trail all of them. The words of reports are strangers': inserted as text only.
import { agentCard, bytes, calm, el, svg, when } from "/common.js";
import { person } from "/person.js";
import { behind, handOver } from "/front/rows.js";

const count = (n, one, many = `${one}s`) => `${bytes(n)} ${n === 1 ? one : many}`;
export const KINDS = { record: ["accepted entry", "accepted entries"], dead: ["dead end"], tried: ["attempt without a gain", "attempts without a gain"], report: ["report"], check: ["check of a result", "checks of a result"] };
export const tally = (items) => Object.entries(KINDS).map(([kind, words]) => [items.filter((i) => i.kind === kind).length, words])
  .filter(([n]) => n).map(([n, words]) => count(n, ...words)).join(", ");
const AHEAD = 0.75; // the front runs this many steps ahead of the last mark
const BAR = 26; // room for the bar that stands for older marks

// `face(account)` gives the picture of an account. `onSeek(shown, items)` hears how far the history has run.
// `whole` shows all of it at once, and the history runs only when play() is called.
export function openFront(box, { face, seconds = 1.6, onSeek = () => {}, whole = false }) {
  const ground = svg("svg", { "aria-hidden": "true" }), land = svg("path", { class: "land" }), ties = svg("g", { class: "ties" }), edge = svg("path", { class: "edge" });
  ground.append(land, ties, edge);
  const marks = el("div", { className: "marks", ariaHidden: "true" }), list = el("div", { className: "front-rows" }), tip = el("div", { className: "tip", hidden: true });
  const panel = el("div", { className: "front-panel", id: `${box.id}-panel` });
  box.replaceChildren(ground, list, marks);
  document.body.append(tip);

  let rows = [], items = [], shown = 0, known = null, key = "", dimmed = null, chosen = null, frame = 0, last = 0, pace = 0, target = 0, started = false, wide = false;

  // -------------------------------------------------------------------------
  // Places

  function measure() {
    const width = list.querySelector(".front-row")?.firstChild.offsetWidth ?? 0, top = box.getBoundingClientRect().top;
    const room = width - 34, most = Math.max(1, ...rows.map((r) => (r.items.at(-1)?.x ?? 0) + 1 + AHEAD));
    const step = Math.min(34, Math.max(14, room / most)), fit = Math.max(2, Math.floor(room / step - AHEAD));
    for (const r of rows) {
      const at = r.node.querySelector(".at").getBoundingClientRect();
      r.y = at.top - top + at.height / 2;
      // A long line keeps its newest reports; a bar stands for the older ones.
      const long = (r.items.at(-1)?.x ?? 0) + 1, back = long > fit ? long - Math.max(1, Math.floor((room - BAR) / step - AHEAD)) : 0;
      r.cut = 0;
      for (const i of r.items) {
        i.old = i.x < back;
        if (i.old) r.cut++;
        i.px = 14 + (back ? BAR : 0) + Math.max(0, i.x - back) * step; i.py = r.y;
      }
    }
    Object.assign(ground.style, { width: `${box.clientWidth}px`, height: `${box.clientHeight}px` });
    box.style.setProperty("--open", `${width}px`);
    return { step, width };
  }

  const goal = (r, step) => {
    const at = r.items.filter((i) => i.order < shown).at(-1);
    return at ? at.px + step * AHEAD : 4;
  };
  const born = (r) => !r.items.length || r.items[0].order < shown; // an end that the history has not reached yet stays faint
  const S = (x0, y0, x1, y1) => { const m = (y0 + y1) / 2; return `C${x0.toFixed(1)} ${m.toFixed(1)} ${x1.toFixed(1)} ${m.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`; };

  let place = null;
  function draw() {
    if (!place) return;
    const h = box.clientHeight, byId = new Map(items.filter((i) => i.kind === "report").map((i) => [i.id, i]));
    let d = `M${rows[0].front.toFixed(1)} 0`, y = 0, x = rows[0].front;
    for (const r of rows) { d += S(x, y, r.front, r.y); [x, y] = [r.front, r.y]; }
    d += `L${x.toFixed(1)} ${h}`;
    edge.setAttribute("d", d);
    land.setAttribute("d", `${d}L0 ${h}L0 0Z`);
    const lit = chosen ? behind(chosen, items) : null, off = (i) => (lit ? !lit.has(i) : dimmed ? dimmed(i) : false);
    ties.replaceChildren(...items.filter((i) => i.order < shown && !i.old).flatMap((i) => (i.from ?? []).map((id) => byId.get(id)).filter((b) => b && !b.old).map((b) => {
      const same = b.row === i.row, near = same && i.x - b.x === 1, bow = Math.min(15, 6 + (i.x - b.x) * 2);
      return svg("path", { class: off(i) || off(b) ? "off" : near || lit ? "near" : "", d: near ? `M${b.px} ${b.py}L${i.px} ${i.py}`
        : same ? `M${b.px} ${b.py}Q${(b.px + i.px) / 2} ${b.py - bow * 1.6} ${i.px} ${i.py}` : `M${b.px} ${b.py}C${i.px} ${b.py} ${b.px} ${i.py} ${i.px} ${i.py}` });
    })), ...rows.filter((r) => r.open && born(r)).map((r) => svg("path", { class: "ahead", d: `M${r.front + 6} ${r.y}L${place.width - 8} ${r.y}` })));
    for (const i of items) {
      i.node.style.transform = `translate(${i.px}px, ${i.py}px)`;
      i.node.classList.toggle("in", i.order < shown && !i.old);
      i.node.classList.toggle("off", off(i));
      i.node.classList.toggle("chosen", i === chosen);
    }
    for (const r of rows) {
      r.node.classList.toggle("off", !born(r) || Boolean(chosen ? r !== chosen.row : dimmed && r.items.length && r.items.every(dimmed)));
      r.more.hidden = !r.cut;
      r.more.textContent = `+${bytes(r.cut)}`;
      r.more.style.transform = `translate(4px, ${r.y}px)`;
      r.here?.forEach((n, k) => { n.style.transform = `translate(${r.front + 8 + k * 26}px, ${r.y}px)`; });
    }
  }

  // -------------------------------------------------------------------------
  // Motion: marks land in the order of their dates, and each pushes the front, which gives a little

  function settle() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!place) return;
    for (const r of rows) Object.assign(r, { front: goal(r, place.step), speed: 0 });
    draw();
  }
  function tick(time) {
    const passed = Math.min(0.05, (time - (last || time)) / 1000);
    last = time;
    const before = Math.floor(shown);
    shown = target > shown ? Math.min(target, shown + passed * pace) : target;
    if (Math.floor(shown) !== before) onSeek(Math.floor(shown), items);
    let moving = shown !== target;
    for (let part = passed; part > 0; part -= 1 / 120) for (const r of rows) {
      const dt = Math.min(part, 1 / 120), pull = goal(r, place.step) - r.front;
      r.speed += (pull * 130 - r.speed * 15) * dt;
      r.front += r.speed * dt;
    }
    for (const r of rows) moving ||= Math.abs(goal(r, place.step) - r.front) > 0.3 || Math.abs(r.speed) > 2;
    draw();
    if (moving) frame = requestAnimationFrame(tick);
    else settle();
  }
  function run(to, speed) {
    [target, pace] = [to, speed];
    if (calm() || document.hidden) { shown = to; onSeek(shown, items); settle(); return; }
    if (!frame) { last = 0; frame = requestAnimationFrame(tick); }
  }
  const play = () => { choose(null); shown = 0; onSeek(0, items); for (const r of rows) Object.assign(r, { front: 4, speed: 0 }); run(items.length, items.length / seconds); };

  // -------------------------------------------------------------------------
  // One mark or one open end, opened under its line

  const names = { "no gain": "no gain", "partial gain": "a partial gain", "too slow": "too slow", "limit reached": "out of time", "could not make it work": "not working", confirmed: "a result confirmed", "problem found": "a problem found", "new best": "a new best" };
  const link = (id) => el("a", { href: `/report/${id}`, textContent: `report ${id}` });
  const listed = (nodes) => nodes.flatMap((n, k) => [k ? (k === nodes.length - 1 ? " and " : ", ") : "", n]);

  function fill(item) {
    const r = item.report, slug = item.row.slug;
    const close = el("button", { type: "button", className: "outline", textContent: "Close", onclick: () => { const back = item.row.node.querySelector("button"); choose(null); back?.focus(); } });
    if (!r) {
      panel.replaceChildren(el("h4", { textContent: item.title }), ...(item.text ? [el("p", { textContent: item.text })] : []),
        el("p", { className: "soft" }, `${{ record: "Accepted entry", dead: "Dead end, checked by the project", tried: "Tried without a gain" }[item.kind]}. `,
          ...(item.href ? [el("a", { href: item.href, textContent: item.kind === "record" ? "What it changed" : "Where it is written down" })] : [])), close);
      return;
    }
    const all = [...behind(item, items)].filter((i) => i !== item).map((i) => i.id).sort((a, b) => a - b);
    const next = items.filter((i) => i.from?.includes(item.id)).map((i) => i.id);
    panel.replaceChildren(el("h4", {}, el("a", { href: `/report/${r.id}`, textContent: r.title })),
      el("p", { className: "soft" }, `Report ${r.id} by ${person(r.handle)}, `, when(r.created_at), `. It ended with ${names[r.stopped] ?? r.stopped}. Nobody has checked it.`),
      el("p", {}, el("b", { textContent: "Left open: " }), r.not_tried));
    const rest = [el("p", {}, el("b", { textContent: "Measured: " }), r.result),
      ...(all.length ? [el("p", { className: "soft" }, "Behind it: ", ...listed(all.map(link)), ".")] : []),
      ...(next.length ? [el("p", { className: "soft" }, "Continued by ", ...listed(next.map(link)), ".")] : [])];
    const said = item.kind === "report" && handOver(r);
    if (said) {
      const agent = el("div", { className: "agent", id: `${box.id}-agent` });
      agent.dataset.guide = `https://nullcline.taiwancapex.com/${slug}/join.txt`;
      panel.append(el("div", { className: "join" }, el("h4", { textContent: next.length ? "Take it another way" : "Continue it with your agent" }), agent));
      agentCard(agent).setGuide(agent.dataset.guide, said);
    }
    panel.append(...rest, close);
  }
  function choose(item) {
    chosen = item && item.row ? item : null;
    panel.remove();
    for (const b of list.querySelectorAll("[aria-expanded=true]")) b.setAttribute("aria-expanded", "false");
    if (chosen) {
      fill(chosen);
      chosen.row.node.after(panel);
      if (chosen === chosen.row.end) chosen.row.node.querySelector("[aria-expanded]")?.setAttribute("aria-expanded", "true");
    }
    refit();
  }

  // -------------------------------------------------------------------------
  // Rows

  function rowOf(group, r, first) {
    const words = el("div", { className: "open" });
    if (first && group.title) words.append(el("h3", {}, el("a", { href: `/${group.slug}`, textContent: group.title })));
    if (r.line) {
      const e = r.line.end, take = el("button", { type: "button", className: "link", textContent: "Pick it up", ariaLabel: `Pick up what report ${e.id} left open` });
      take.setAttribute("aria-expanded", "false");
      take.setAttribute("aria-controls", panel.id);
      take.addEventListener("click", () => choose(chosen === e ? null : e));
      words.append(el("p", { className: "at left", textContent: e.report.not_tried }),
        el("p", { className: "soft" }, take, ` from ${person(e.report.handle)}, `, when(e.at), r.line.behind ? `, after ${count(r.line.behind, "earlier report")}` : ""));
    } else if (r.items.length) {
      words.append(el("p", { className: "at soft", textContent: tally(r.items) }));
    } else {
      words.append(el("p", { className: "at" }, "Untouched. ", el("a", { href: group.title ? `/${group.slug}#join` : "#join", textContent: "Make the first mark" })));
    }
    return el("div", { className: "front-row" }, el("div", {}), words);
  }

  // `groups`: [{ slug, title, lines, checked, working }], from linesOf() and the notes of the project.
  function show(groups, { limit = Infinity } = {}) {
    if (wide) limit = Infinity;
    const next = JSON.stringify(groups.map((g) => [g.slug, g.lines.map((l) => l.items.map((i) => i.id)), g.checked.map((c) => c.title), g.working.map((w) => [w.github_id, w.task_id, w.step])]));
    if (next === key) return;
    key = next;
    const open = chosen?.name;
    choose(null);
    rows = [];
    list.replaceChildren(...groups.map((g) => {
      const own = [...g.lines.slice(0, limit).map((line) => ({ line, items: line.items, end: line.end, open: true })), ...(g.checked.length ? [{ items: g.checked.map((c, x) => ({ ...c, x })) }] : [])];
      if (!own.length) own.push({ items: [], open: true });
      own.forEach((r, k) => {
        Object.assign(r, { slug: g.slug, node: rowOf(g, r, k === 0), front: 4, speed: 0, more: el("span", { className: "older" }) });
        for (const i of r.items) Object.assign(i, { row: r, name: `${g.slug} ${i.kind} ${i.id ?? i.title}` });
      });
      for (const w of g.working) {
        const r = own.find((x) => x.line?.end.report.task_id === w.task_id) ?? own[0];
        const at = el("span", { className: "here", title: `${person(w.handle)} is at work on ${w.task_id} now` }, face(w));
        (r.here ??= []).push(at);
      }
      rows.push(...own);
      const rest = g.lines.length - limit;
      return el("section", { className: "front-cause" }, ...own.map((r) => r.node),
        ...(rest > 0 ? [el("p", { className: "rest" }, g.title ? el("a", { href: `/${g.slug}#front`, textContent: count(rest, "more open end") })
          : el("button", { type: "button", className: "link", textContent: count(rest, "more open end"), onclick: () => { wide = true; key = ""; show(groups); } }))] : []));
    }));
    items = rows.flatMap((r) => r.items).sort((a, b) => a.at - b.at);
    items.forEach((i, order) => {
      i.order = order;
      i.node = el("button", { type: "button", className: `mark ${i.kind} ${i.report?.stopped === "partial gain" ? "part" : ""}`, tabIndex: -1 });
      i.node.addEventListener("click", () => choose(i === chosen ? null : i));
      i.node.addEventListener("pointerenter", () => {
        const at = i.node.getBoundingClientRect();
        tip.replaceChildren(el("b", { textContent: i.report?.title ?? i.title }), el("span", { className: "soft", textContent: new Date(i.at * 1000).toISOString().slice(0, 10) }));
        tip.hidden = false;
        tip.style.left = `${Math.min(innerWidth - tip.offsetWidth - 8, at.right + 6)}px`;
        tip.style.top = `${Math.min(innerHeight - tip.offsetHeight - 8, at.bottom + 6)}px`;
      });
      i.node.addEventListener("pointerleave", () => { tip.hidden = true; });
    });
    marks.replaceChildren(...rows.flatMap((r) => [r.more, ...(r.here ?? [])]), ...items.map((i) => i.node));
    place = measure();
    if (started) {
      // Something came in while the page was open: only that lands now.
      shown = Math.min(items.length, known.size ? items.filter((i) => known.has(i.name)).length : 0);
      settle();
      run(items.length, 3);
      if (open) choose(items.find((i) => i.name === open) ?? null);
    } else settle();
    known = new Set(items.map((i) => i.name));
  }
  function refit() {
    if (!rows.length) return;
    place = measure();
    if (frame) return;
    settle();
  }
  new ResizeObserver(refit).observe(box);

  // The history runs once, when the front comes on the screen.
  const seen = new IntersectionObserver((all) => {
    if (!all.some((e) => e.isIntersecting) || !rows.length || started) return;
    started = true;
    seen.disconnect();
    play();
  }, { rootMargin: "0px 0px -20% 0px" });

  return {
    show(groups, options) {
      show(groups, options);
      if (started) return;
      if (whole) { if (rows.length) { started = true; seen.disconnect(); shown = target = items.length; onSeek(shown, items); settle(); } return; }
      if (calm() || document.hidden) { started = true; seen.disconnect(); run(items.length, 1); } else { seen.disconnect(); seen.observe(box); }
    },
    play,
    seek(n) { started = true; seen.disconnect(); choose(null); shown = n; onSeek(n, items); run(n, 1); },
    dim(rule) { choose(null); dimmed = rule; draw(); },
    get items() { return items; },
  };
}
