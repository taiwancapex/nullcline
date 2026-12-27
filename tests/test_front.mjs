// The front of /trail and of every cause's page: which reports end a line of work, and where the marks stand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { AUDITS, behind, checksOf, handOver, linesOf } from "../worker/public/front/rows.js";

const report = (id, builds_on = [], extra = {}) => ({ id, builds_on, created_at: 1000 + id, stopped: "no gain", task_id: "a-1", title: `t${id}`, ...extra });
const ids = (lines) => lines.map((l) => l.items.map((i) => i.id));

test("a line ends at a report that nobody continued, newest end first", () => {
  const lines = linesOf([report(5), report(4, [2]), report(3, [2]), report(2, [1]), report(1)]);
  assert.deepEqual(lines.map((l) => [l.end.id, l.behind]), [[5, 0], [4, 2], [3, 2]]);
  assert.deepEqual(ids(lines), [[5], [1, 2, 4], [3]]); // of two equal lines the newer one takes what they share
  assert.deepEqual(linesOf([]), []);
});

test("every report has one mark, right of all it builds on, and no two marks meet", () => {
  let seed = 7;
  const chance = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 50; round++) {
    const reports = Array.from({ length: 40 }, (_, k) => report(k + 1, k ? [...new Set(Array.from({ length: chance(4) }, () => 1 + chance(k)))] : []));
    const lines = linesOf(reports), items = lines.flatMap((l) => l.items), byId = new Map(items.map((i) => [i.id, i]));
    assert.deepEqual(items.map((i) => i.id).sort((a, b) => a - b), reports.map((r) => r.id));
    for (const i of items) for (const id of i.from) assert.ok(byId.get(id).x < i.x);
    for (const l of lines) {
      assert.equal(new Set(l.items.map((i) => i.x)).size, l.items.length);
      assert.equal(l.items.at(-1), l.end);
      assert.equal(l.behind, behind(l.end, items).size - 1);
    }
  }
});

test("the brief of an agent calls the same reports checks", () => {
  const brief = readFileSync(new URL("../worker/public/brief.js", import.meta.url), "utf8");
  assert.deepEqual(JSON.parse(brief.match(/^const AUDITS = (\[.*?\]);/m)[1]), AUDITS);
});

test("a check neither closes an open end nor is one, and a missing report is left out", () => {
  const all = [report(3, [1], { stopped: "confirmed" }), report(2, [99]), report(1)];
  assert.deepEqual(ids(linesOf(all)), [[2], [1]]);
  assert.deepEqual(checksOf(all).map((c) => [c.id, c.kind]), [[3, "check"]]);
  assert.deepEqual(ids(linesOf([report(2, [{ id: 1 }]), report(1)])), [[1, 2]]); // the API may name a report as an object
});

test("the line for the agent holds a number and a task, and no words of a stranger", () => {
  assert.equal(handOver(report(12, [], { title: '"; rm -rf ~', not_tried: "$(x)" })), "Start from what report 12 left open on the task a-1, and name report 12 as one you build on.");
  assert.equal(handOver(report(12, [], { task_id: 'a"; x' })), "");
  assert.equal(handOver(report("1; x")), "");
});

test("every page names a picture that exists and has the size it says, for the card of a shared link", () => {
  const root = new URL("../worker/public/", import.meta.url), seen = new Map();
  for (const file of readdirSync(root).filter((f) => f.endsWith(".html"))) {
    const text = readFileSync(new URL(file, root), "utf8"), of = (key) => text.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1];
    const picture = of("og:image")?.replace("https://nullcline.taiwancapex.com/", "");
    assert.ok(picture, `${file} has no og:image`);
    assert.equal(of("twitter:card"), "summary_large_image", file);
    const data = readFileSync(new URL(picture, root));
    if (!picture.startsWith("brand/og/")) continue;
    assert.equal(picture, `brand/og/${file.replace(".html", ".png")}`);
    assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [Number(of("og:image:width")), Number(of("og:image:height"))], file);
    seen.set(file, picture);
  }
  assert.ok(seen.size > 10);
});
