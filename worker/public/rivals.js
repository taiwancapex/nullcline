// "Numbers from outside" on the page of a cause: the table is written by worker/seed_hutter.mjs from
// causes/<slug>/rivals.json, and this adds the best entry here and how far the two are apart.
// A number under other rules is never called a win or a loss.
import { bytes } from "/common.js";

const UNIT = { scheme: "multiplication", life: "cell", rounds: "metre", bundle: "byte" };
const FIELD = { scheme: "rank", life: "cells", rounds: "metres", bundle: "bytes" };
const km = (metres) => (metres / 1000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const plural = (n, unit) => `${bytes(n)} ${unit}${n === 1 ? "" : "s"}`;

// How far the best entry is from a number from outside. Fewer is better; additions break a tie.
export function standing(kind, best, theirs, how) {
  const [n, unit] = best[0] !== theirs[0] ? [theirs[0] - best[0], UNIT[kind]]
    : best[1] === null || theirs[1] === null ? [0, ""] : [theirs[1] - best[1], "addition"];
  const far = kind === "rounds" && unit === "metre" ? `${km(Math.abs(n))} km` : plural(Math.abs(n), unit);
  if (how === "other") return n === 0 ? "Same number, other rules" : `${far} ${n > 0 ? "fewer here" : "away"}, other rules`;
  return n === 0 ? "Level" : `Best here is ${far} ${n > 0 ? "ahead" : "behind"}`;
}

export function showRivals(table, tasks) {
  if (!table) return;
  const kind = table.dataset.kind ?? "bundle";
  for (const row of table.tBodies[0].rows) {
    const task = tasks.find((t) => t.id === row.dataset.task);
    if (!task) continue;
    const best = [task[`best_${FIELD[kind]}`], kind === "scheme" ? task.best_additions : null];
    const theirs = [Number(row.dataset.score), row.dataset.additions === undefined ? null : Number(row.dataset.additions)];
    row.cells[3].textContent = kind === "rounds" ? km(best[0]) : best[1] === null || theirs[1] === null ? bytes(best[0]) : `${bytes(best[0])} / ${bytes(best[1])}`;
    row.cells[4].textContent = standing(kind, best, theirs, row.dataset.how);
  }
  shorten(table);
}

// On a phone every row is a block of its own, so the first four are in view and a button shows the rest.
const FEW = 4; // as in style.css, which also hides the button on wider screens
function shorten(table) {
  const n = table.tBodies[0].rows.length;
  if (n <= FEW + 1 || table.dataset.short) return;
  table.dataset.short = "yes";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "outline rivals-more";
  button.setAttribute("aria-controls", table.id);
  const draw = (short) => {
    table.classList.toggle("short", short);
    button.setAttribute("aria-expanded", String(!short));
    button.textContent = short ? `Show all ${n} numbers` : "Show fewer";
  };
  button.addEventListener("click", () => {
    const short = !table.classList.contains("short");
    draw(short);
    if (short) button.scrollIntoView({ block: "center" });
  });
  draw(true);
  table.parentElement.after(button);
}
