// A picture for each hosted cause's page, by slug. seed_hutter.mjs puts them above the tasks.

// Strassen (1969), in the format of causes/fmm: u over A, v over B, w over C transposed. A test
// has the verifier check it, so that the picture cannot show a wrong scheme.
export const STRASSEN = {
  n: [2, 2, 2], m: 7,
  u: [[1, 0, 0, 1], [0, 0, 1, 1], [1, 0, 0, 0], [0, 0, 0, 1], [1, 1, 0, 0], [-1, 0, 1, 0], [0, 1, 0, -1]],
  v: [[1, 0, 0, 1], [1, 0, 0, 0], [0, 1, 0, -1], [-1, 0, 1, 0], [0, 0, 0, 1], [1, 1, 0, 0], [0, 0, 1, 1]],
  w: [[1, 0, 0, 1], [0, 1, 0, -1], [0, 0, 1, 1], [1, 1, 0, 0], [-1, 0, 1, 0], [0, 0, 0, 1], [1, 0, 0, 0]],
};
const unit = (i) => [0, 1, 2, 3].map((k) => Number(k === i));
// The rule from school: C[i][j] = A[i][0] B[0][j] + A[i][1] B[1][j].
const SCHOOL = [0, 1, 2, 3].flatMap((c) => [0, 1].map((k) => [unit((c >> 1) * 2 + k), unit(k * 2 + (c & 1))]));

const NAMES = ["11", "12", "21", "22"];
function sum(letter, row) {
  const terms = row.flatMap((c, i) => (c ? [[c, `${letter}${NAMES[i]}`]] : [])).sort((a, b) => b[0] - a[0]);
  return terms.map(([c, name], i) => `${c < 0 ? (i ? " \u2212 " : "\u2212") : i ? " + " : ""}${name}`).join("");
}
const square = (row) => `<span class="grid2">${row.map((c) => (
  c ? `<i class="${c > 0 ? "plus" : "minus"}">${c > 0 ? "+" : "\u2212"}</i>` : "<i></i>")).join("")}</span>`;
const products = (list, label) => `
      <div role="img" aria-label="${label}"><ol class="products" role="presentation">
${list.map(([a, b]) => `        <li>${square(a)}<b>\u00d7</b>${square(b)}</li>`).join("\n")}
      </ol></div>`;
const written = (list) => list.map(([a, b], i) => {
  const [x, y] = [sum("A", a), sum("B", b)].map((s) => (s.includes(" ") ? `(${s})` : s));
  return `M${i + 1} = ${x} \u00d7 ${y}`;
});
const strassen = STRASSEN.u.map((a, i) => [a, STRASSEN.v[i]]);
// Column z of w belongs to C transposed, so C12 is column 2 and C21 is column 1.
const results = [0, 2, 1, 3].map((z, i) => `C${NAMES[i]} = ${
  STRASSEN.w.map((row, r) => [row[z], `M${r + 1}`]).filter(([c]) => c).sort((a, b) => b[0] - a[0])
    .map(([c, name], k) => `${c < 0 ? " \u2212 " : k ? " + " : ""}${name}`).join("")}`);

// Pages whose picture stands beside the title. `picture` goes to its right, `below` under the text on its left;
// on a phone the picture comes right after the title. FIGURES then has only the explanation, further down.
export const TOPS = {
  rounds: {
    picture: `  <div class="top-picture" id="picture">
    <div class="tabs pick" id="rounds-pick" role="tablist" aria-label="Task on the map">
      <button type="button" role="tab" aria-controls="rounds-panel" data-value="rounds-electronics" aria-selected="true">Electronics<small>851 sites, 4 bases</small></button>
      <button type="button" role="tab" aria-controls="rounds-panel" data-value="rounds-taiwan" aria-selected="false">All industries<small>4,584 sites, 6 bases</small></button>
    </div>
    <div id="rounds-panel" role="tabpanel" aria-label="Plan">
      <div id="rounds" role="img" aria-label="Map of the rounds in Taiwan; the table lists them by base"></div>
      <p id="rounds-note">Loading the plan</p>
      <p class="soft" id="rounds-readout"></p>
    </div>
  </div>
`,
    below: `  <div class="top-below">
    <table id="rounds-table" aria-label="The plan on the map, by base">
      <thead><tr><th>From</th><th class="num">Rounds</th><th class="num">Stops</th><th class="num">Distance</th></tr></thead>
      <tbody>${'<tr><td>–</td><td class="num">–</td><td class="num">–</td><td class="num">–</td></tr>'.repeat(4)}</tbody>
    </table>
    <p class="soft"><a href="#plan">What the map shows, and where the sites come from</a></p>
  </div>
`,
  },
  life: {
    picture: `  <div class="top-picture" id="picture">
    <div class="ship">
      <div id="ship" role="img" aria-label="A spaceship flying through the Game of Life"></div>
    </div>
    <p class="soft" id="ship-note">Loading the ship</p>
  </div>
`,
    below: "",
  },
};

export const FIGURES = {
  bestknown: `  <section id="tables">
    <h2>Three tables, and who keeps them</h2>
    <p>Each task takes one number from a table that somebody else has kept for years. The number is written into the task with the day it was read, and never changes there. An answer is accepted if it is better than that number and than every answer accepted here before.</p>
    <div class="scroll"><table>
      <thead><tr><th>Problem</th><th>An answer is</th><th>Counts</th><th>Table</th></tr></thead>
      <tbody>
        <tr><td>Sorting networks</td><td>Comparators on 13 to 20 wires that sort every input</td><td>Fewer comparators</td><td><a href="https://bertdobbelaere.github.io/sorting_networks.html" rel="noopener">Bert Dobbelaere's list</a>, updated 24 December 2026</td></tr>
        <tr><td>Covering designs</td><td>Blocks of k out of v points, so that every set of t points lies in a block</td><td>Fewer blocks</td><td><a href="https://www.coveringrepository.com/" rel="noopener">Covering Repository</a>, which continues Dan Gordon's La Jolla Covering Repository</td></tr>
        <tr><td>Kissing configurations</td><td>Points in 11 or 12 dimensions, no two closer to each other than the farthest is from the origin</td><td>More points</td><td><a href="https://cohn.mit.edu/kissing-numbers/" rel="noopener">Henry Cohn's table of kissing numbers</a></td></tr>
      </tbody>
    </table></div>
    <p>These tables move. In December 2026 the list of sorting networks took two networks that an AI-driven search had found, the Covering Repository listed dozens of new coverings on 25 December alone, and the table of kissing numbers credits 604 in 11 dimensions to a 2026 preprint about AI agents. A task here still names the number of its day, so look at the table before a long search.</p>
    <p>Nullcline checks an answer and keeps a public record of it: who, when, the file and its hash. It sends nothing to the keeper of a table. Whoever beats a number sends the answer there themselves, under the rules of that table. Dobbelaere's list gives a mail address for improved results, and Cohn's table asks to be told of improvements. The Covering Repository takes uploads from its subscribers only, through its own program.</p>
    <p class="soft">Nullcline is not connected with these tables or their keepers. The numbers are theirs. The 13-wire network in our tests is from Dobbelaere's list. No other answer from a table is copied here.</p>
  </section>
`,
  rounds: `  <section id="plan">
    <h2>What the map shows</h2>
    <p>Each dot is a site and each loop is one round: out from a base, up to 12 stops, and back. The numbers mark the bases, which are part of the answer. Move one, and hundreds of rounds change.</p>
    <p>The same question comes up for anyone who services machines, delivers parts or collects waste. Here the distances are straight lines and not roads, and the sites are the 4.8% of Taiwan's registered factories whose position is in a public list of environmental permits. A short plan shows a good method, not a schedule for real vans.</p>
    <p>Teaching operations research? A <a href="/rounds-homework" hreflang="zh-Hant">classroom version in Traditional Chinese</a> has seven smaller instances and a grading script.</p>
    <p class="soft">Sites: Resource Circulation Administration, Ministry of Environment, 2026, <a href="https://data.gov.tw/dataset/118447">dataset 118447</a>, and Industrial Development Administration, Ministry of Economic Affairs, 2026, <a href="https://data.gov.tw/dataset/6569">dataset 6569</a>. The Open Data is made available to the public under the <a href="https://data.gov.tw/license">Open Government Data License</a>, version 1.0. Positions only, without names.</p>
  </section>
`,
  life: `  <section id="flight">
    <h2>What makes a ship fly</h2>
    <p>Every cell of the grid is alive or dead. A living cell stays alive with two or three living neighbours, and a dead one comes alive with three. Nobody steers: these two rules alone move the ship.</p>
    <p>Most known ships fly straight ahead or along a diagonal. Slope 3 means three cells sideways for every cell up or down. An earlier ship that does this, the camelship, has more than 200,000 cells. The smallest one now, the solifuge, was built by Nora Brown in 2025.</p>
  </section>
`,
  fmm: `  <section id="picture">
    <h2>What fewer steps look like</h2>
    <p>Each picture below is one multiplication for two 2\u00d72 matrices, A on the left and B on the right. A plus or a minus marks the numbers that are added or subtracted first.</p>
    <figure class="steps-figure">
      <figcaption><strong>The rule from school: 8 multiplications</strong></figcaption>${products(SCHOOL, "Eight products, each of one number of A and one number of B")}
      <figcaption><strong>Strassen, 1969: 7 multiplications</strong></figcaption>${products(strassen, "Seven products of sums; the list below writes them out")}
    </figure>
    <p>Strassen adds more and multiplies less. Used on blocks of a large matrix, one multiplication less at every level adds up. The tasks ask for the same with larger matrices, where nobody knows the smallest number.</p>
    <details>
      <summary>Strassen's scheme written out</summary>
      <pre><code>${[...written(strassen), "", ...results].join("\n")}</code></pre>
    </details>
  </section>
`,
  climate: `  <section id="picture">
    <h2>Which years are hard to pack</h2>
    <p>The space one temperature takes, in bits, by year. Lower is better, because the program guessed the year better. Entry 3 learns from neighbouring stations, so it gets better as stations are added.</p>
    <ul class="legend"><li><i class="line base"></i>Starting file</li><li><i class="line best"></i>Entry 3</li></ul>
    <div class="chart bits" id="bits"><p class="soft">Loading the chart</p></div>
    <p>In 2007 and 2008 the file goes from about 12,000 temperatures a year to under 1,000. Entry 3 then has few neighbours to learn from, and needs about 8 bits instead of 6.5. The chart starts in 1893; the table has the thin years before it too.</p>
    <details>
      <summary>All years as a table</summary>
      <div class="scroll"><table id="bits-table">
        <thead><tr><th class="num">Year</th><th class="num">Temperatures</th><th class="num">Starting file, bits</th><th class="num">Entry 3, bits</th></tr></thead>
        <tbody></tbody>
      </table></div>
    </details>
    <p class="soft">Counted by both encoders while they wrote their files, for the temperatures alone. This shows how well a program predicts the records, not how the climate changed.</p>
  </section>
`,
};
