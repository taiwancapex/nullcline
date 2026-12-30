// Who holds the record of a task, and the accepted entries that nobody has described yet.
import { bytes, el, when } from "/common.js";

// What each entry of a task's history, oldest first, was up against.
const steps = (task, history) => history.map((h, i) => {
  const last = history[i - 1];
  return { ...h, before: last?.total_bytes ?? task.baseline_bytes, from: last && last.handle !== h.handle ? last.handle : null, first: !last };
});

export const account = (handle) => (handle.startsWith("removed:") ? "a removed account" : handle.includes(":") ? "a renamed account" // see person() in worker/src/records.js
  : el("a", { href: `/u/@${handle}`, textContent: `@${handle}` }));

export function showHolder(node, task, history) {
  const best = steps(task, history).at(-1);
  if (!best) {
    node.replaceChildren(el("p", { className: "who", textContent: "Nobody yet" }),
      el("p", { textContent: `No entry has beaten the starting size of ${bytes(task.baseline_bytes)} bytes.` }));
    return;
  }
  const lead = bytes(best.before - best.total_bytes);
  node.replaceChildren(
    el("p", { className: "who" }, account(best.handle)),
    el("p", {}, `${bytes(best.total_bytes)} bytes, accepted `, when(best.judged_at), ". ",
      ...(best.from ? [`Took it from `, account(best.from), ` with ${lead} bytes less. `]
        : [`${lead} bytes less than ${best.first ? "the starting size" : "the same account's entry before"}. `]),
      el("a", { href: `/entry/${best.entry_id}`, textContent: "See the record" })));
}

// Entries that the written timeline below does not have, newest first. They come from the same
// history as the chart, so a new record shows up here by itself.
export function showNewSteps(list, task, history) {
  const told = new Set([...document.querySelectorAll(".timeline:not(.new) h3 a")].map((a) => a.getAttribute("href")));
  const news = steps(task, history).filter((h) => !told.has(`/entry/${h.entry_id}`)).reverse();
  list.hidden = !news.length;
  const nothing = document.getElementById("nothing-yet");
  if (nothing) nothing.hidden = news.length > 0;
  list.replaceChildren(...news.map((h) => el("li", { className: "step" },
    el("p", { className: "soft" }, el("time", {
      dateTime: new Date(h.judged_at * 1000).toISOString(), textContent: new Date(h.judged_at * 1000).toISOString().slice(0, 10),
    }), " \u00b7 New best by ", account(h.handle)),
    el("h3", {}, el("a", { href: `/entry/${h.entry_id}`, textContent: `${bytes(h.before - h.total_bytes)} bytes smaller` })),
    el("p", { textContent: `From ${bytes(h.before)} to ${bytes(h.total_bytes)} bytes. What it changed is not described here yet; its record links to the source.` }))));
}
