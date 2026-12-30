// The tables of /hutter-prize-record, from worker/public/hutter/record.json. seed_hutter.mjs puts the
// text between the markers of the page. Every number there was read from the source that its row
// names: to update, check the sources again, change the JSON and its as_of, and run seed_hutter.mjs.

const SITE = "https://nullcline.taiwancapex.com";
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const n = (x) => x.toLocaleString("en-US");
const day = (iso, month) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month, year: "numeric", timeZone: "UTC" });
const when = (iso, month = "long") => `<time datetime="${iso}">${day(iso, month)}</time>`;
// A claim needs an award of 1% of the fund or more, and the award is fund x (L - S) / L: S is at most 99% of L.
export const claimAtMost = (bytes) => Math.floor(bytes * 99 / 100);

export function check(data) {
  const fail = (text) => { throw new TypeError(`hutter/record.json: ${text}`); };
  if (!/^\d{4}-\d\d-\d\d$/.test(data.as_of)) fail("as_of is not a date");
  for (const list of ["awarded", "tested", "pending"]) {
    let last = Infinity;
    for (const r of data[list]) {
      if (!/^\d{4}-\d\d-\d\d$/.test(r.date) || !r.authors || !r.program) fail(`${list}: a row lacks date, authors or program`);
      if (!Number.isInteger(r.bytes) || r.bytes >= last) fail(`${list}: ${r.program} is not smaller than the row before`);
      if (!data.sources[r.source] || (r.other_source && !data.sources[r.other_source])) fail(`${list}: ${r.program} names an unknown source`);
      last = r.bytes;
    }
  }
  const top = data.awarded.at(-1).bytes;
  if (data.prize_page.last_award_bytes !== top) fail("last_award_bytes is not the last awarded row");
  if (data.prize_page.next_claim_below !== claimAtMost(top)) fail("next_claim_below is not 99% of the last award");
  return data;
}

export function recordSection(data) {
  check(data);
  const link = (key, text) => `<a href="${escape(data.sources[key].url)}" rel="noopener">${escape(text ?? data.sources[key].name)}</a>`;
  const last = data.awarded.at(-1), small = data.tested.at(-1);
  const row = (r, status) => `
        <tr><td>${escape(r.program)}</td><td class="num">${n(r.bytes)}</td><td>${when(r.date, "short")}</td><td>${escape(r.authors)}</td><td>${status(r)}</td><td>${link(r.source)}</td></tr>`;
  const table = (rows, status) => `
    <div class="scroll"><table class="record">
      <thead><tr><th>Program</th><th class="num">Bytes</th><th>Submitted</th><th>Author</th><th>Status</th><th>Source</th></tr></thead>
      <tbody>${rows.map((r) => row(r, status)).join("")}
      </tbody>
    </table></div>`;
  const differ = data.tested.filter((r) => r.other_bytes);
  const weights = data.nullcline.baseline_bytes * data.nullcline.copies;
  const gap = small.bytes - claimAtMost(small.bytes);
  const ld = {
    "@context": "https://schema.org", "@type": "Dataset",
    name: "Hutter Prize records for enwik9",
    description: `Total sizes of Hutter Prize entries for enwik9 by status: ${data.awarded.length - 1} awards since ${data.awarded[0].date.slice(0, 4)}, ${data.tested.length} entries that passed testing and are open for public comment, and ${data.pending.length} that wait for tests. Each row names its source. Checked on ${data.as_of}.`,
    url: `${SITE}/hutter-prize-record`, dateModified: data.as_of, isAccessibleForFree: true,
    creator: { "@type": "Organization", name: "Nullcline", url: `${SITE}/` },
    isBasedOn: Object.values(data.sources).map((s) => s.url),
    variableMeasured: "Total size in bytes of the compressor or decompressor and the compressed enwik9",
    distribution: [{ "@type": "DataDownload", encodingFormat: "application/json", contentUrl: `${SITE}/hutter/record.json` }],
  };
  return `
  <script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>
  <p class="lead">The last Hutter Prize award went to ${escape(last.program)} by ${escape(last.authors)}: ${n(last.bytes)} bytes for enwik9, submitted on ${when(last.date)}. Since then ${data.tested.length} smaller entries have passed the committee's tests and are open for public comment. The smallest is ${escape(small.program)} at ${n(small.bytes)} bytes. None of them is on the prize page yet.</p>
  <p class="soft">As of ${when(data.as_of)}. Every row names the page its number was read from. Nullcline is not affiliated with the prize, and its committee alone decides awards.</p>

  <dl class="stats" aria-label="Hutter Prize records in short">
    <div><dt>Last award</dt><dd>${n(last.bytes)}</dd><dd class="soft">bytes, ${escape(last.program)}</dd></div>
    <div><dt>Smallest tested</dt><dd>${n(small.bytes)}</dd><dd class="soft">bytes, not awarded yet</dd></div>
    <div><dt>Next claim, prize page</dt><dd>${n(data.prize_page.next_claim_below)}</dd><dd class="soft">bytes, it asks for fewer</dd></div>
    <div><dt>99% of smallest tested</dt><dd>${n(claimAtMost(small.bytes))}</dd><dd class="soft">bytes, if it is awarded</dd></div>
  </dl>

  <section id="awarded">
    <h2>Awarded records</h2>
    <p>These are the rows of the ${link("prize")} for enwik9, the first gigabyte of English Wikipedia. A total counts the compressed file and the program that restores it. ${link("wikipedia", "Wikipedia")} and ${link("epoch", "Epoch AI")} list the same eight rows and end with ${escape(last.program)}.</p>${table(data.awarded, (r) => (r.award_eur ? `Awarded, €${n(r.award_eur)}` : escape(r.note)))}
  </section>

  <section id="tested">
    <h2>Passed testing, open for public comment</h2>
    <p>On 19 December 2026 a member of the prize committee listed these ${data.tested.length} entries in the ${link(data.tested_source, "prize's discussion group")} as having passed its tests and being open for public comment. The rules ask for a comment period of 30 days or more before an award. Authors and sizes are those of the ${link("ltcb")}, which the same committee member keeps.</p>${table(data.tested, () => "Passed testing, not awarded")}
    ${differ.map((r) => `<p class="soft">${escape(r.program)}: the benchmark gives ${n(r.bytes)} bytes and ${link(r.other_source, "the list of 19 December")} gives ${n(r.other_bytes)}.</p>`).join("\n    ")}
  </section>

  <section id="pending">
    <h2>Submitted, tests pending</h2>
    <p>The benchmark marks these entries as pending, with sizes that their authors reported. The same thread of the discussion group says that an entry of 91,344,485 bytes is being tested and ran over the time limit in one test; it names neither author nor program.</p>${table(data.pending, () => "Reported, not tested yet")}
  </section>

  <section id="next">
    <h2>What the next claim has to beat</h2>
    <p>The ${link("rules")} pay 500,000 euros times (L − S) / L, where S is the new total and L the previous record, and the smallest award is 1% of the fund. A claim therefore needs a total of 99% of L or less. Entries are handled in the order of their submission.</p>
    <ul>
      <li>The prize page still sets L to ${n(last.bytes)} bytes and asks for fewer than ${n(data.prize_page.next_claim_below)}.</li>
      <li>On 4 December 2026 the committee member wrote in the ${link("group-1204", "discussion group")} that later submissions will most likely have to improve on cmix-neif 2.0 by 1%. He named no number.</li>
      <li>If ${escape(small.program)} is awarded and becomes L, 99% of it is ${n(claimAtMost(small.bytes))} bytes, which is ${n(gap)} bytes less. This line is our arithmetic, not a statement of the committee.</li>
    </ul>
  </section>

  <section id="nullcline">
    <h2>How far Nullcline's task is from that</h2>
    <p>The <a href="/hutter">main task here</a> repacks the weights of the language model inside ${escape(small.program.replace(/ [\d.]+$/, ""))}. They take ${n(data.nullcline.baseline_bytes)} bytes and sit in both the compressor and the archive, ${n(weights)} bytes of the total. A step of ${n(gap)} bytes from this task alone would need weights about ${Math.round(gap / weights * 100)}% smaller, so it is one part of a larger goal. The <a href="/hutter#task">best entry so far</a> is on the task's page, checked byte for byte.</p>
  </section>

  <section id="sources">
    <h2>Sources</h2>
    <ul>
      ${Object.values(data.sources).map((s) => `<li><a href="${escape(s.url)}" rel="noopener">${escape(s.name)}</a></li>`).join("\n      ")}
    </ul>
    <p class="soft">The same rows as <a href="/hutter/record.json">JSON</a>.</p>
    <p class="soft">To cite this table: Nullcline. “Hutter Prize records for enwik9.” Checked on ${day(data.as_of, "long")}. ${SITE}/hutter-prize-record</p>
  </section>
  `;
}
