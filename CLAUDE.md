# Nullcline — notes for contributors and coding agents

Distributed, reproducible simulation. Volunteers run deterministic scenarios; a
result counts only once two different GitHub accounts submit the same sha256.
Read `README.md` first for what the API and the scoring do.

## Map

| File | What lives here |
|---|---|
| `sim/engine.py` (469) | The whole engine: deterministic math, `Rng`, canonical JSON, both scenarios, CLI |
| `worker/src/index.js` (440) | Desk API: `/desk/next`, `/desk/beat`, `/desk/submit`, `/api/summary`, `/api/phase-map`, routing, consensus, scoring |
| `worker/src/auth.js` (190) | GitHub sign-in (device flow, and by redirect for `/world`), sessions, account identity |
| `worker/src/google.js` | Google sign-in for `/world` by redirect, and which account ids are Google's |
| `worker/src/http.js` (80) | Shared helpers: errors, JSON replies, body reading, rate limiting, IP → /64 |
| `worker/src/feedback.js`, `worker/public/feedback.js` | Anonymous feedback on a page: `common.js` adds the question to every footer and a button in the corner of long pages. How to read it: `worker/DEPLOY.md` |
| `worker/public/speculation.json` | Named by a header in `_headers`: browsers prerender a page of ours while the pointer rests on its link |
| `worker/schema.sql` (72) | D1 tables. `github_id` is the identity; `handle` is display only |
| `worker/seed_tasks.py` (75) | Builds the 200-cell parameter grid; regenerates `worker/seed.sql` and `worker/public/sim/grid.json` |
| `tests/test_e2e.py` (575) | Everything, including a real `wrangler dev` and a fake GitHub |
| `worker/src/hutter.js` | Hutter uploads (D1 + R2), judge queue, credit, public results |
| `worker/seed_hutter.mjs` | Regenerates `worker/seed_hutter.sql`, hosted causes' pages, `sitemap.xml`, `llms.txt` and the front-page list from `causes/*/`. `worker/public/af185….txt` is the public IndexNow key that TaiwanCapex's daily job checks before it sends this sitemap to search engines |
| `CONTRIBUTING.md` | How to propose a problem, what is accepted, who decides. The name and logos are outside MIT: "License and name" in `README.md` |
| `causes/README.md`, `worker/public/cause.js` | Hosted causes: a folder with `cause.json` and tasks; they share the `hutter_*` tables and judge |
| `worker/figures.mjs`, `worker/public/climate/bits.js` | The picture on a hosted cause's page: `TOPS` beside the title (on phones right under it), `FIGURES` further down. `bits.json` was measured by both encoders with a counter added; the counter is not in the repository |
| `worker/card_pictures.mjs`, `worker/card-pictures.json` | Pictures on the front page's cards, drawn from real data. Run the script by hand, then `seed_hutter.mjs`; a new cause or card needs an entry there (a test counts them), and `hutter` a new run after a record in `site.json`. `/sim`'s shows counts only, never results of unverified cells |
| `worker/public/steps.js` | "Best over time" on a hosted cause's page: one line of steps per task, from `history` in its summary. Hutter's own chart is in `hutter/app.js` |
| `worker/src/records.js`, `worker/public/records.css` | `/u/<github_id>`, `/entry/<id>` and the SVG badges, which are written to the public bucket |
| `worker/src/card.js`, `worker/card_font.py` | `/entry/<id>.png`, the picture of a link to a record: a PNG drawn by hand, with letters from `card-font.bin`, which the script writes from the site's fonts |
| `worker/og_cards.py`, `worker/public/brand/og/` | The picture of a shared link, one per page. Run it after a new page or a change of `og:title`, `og:description` or `card`; `tests/test_front.mjs` finds a missing one |
| `worker/public/holder.js` | Who holds the record of a page's main task, and timeline entries for records that `notes.json` does not describe yet |
| `causes/hutter/` | Cause #1. `verify.mjs` checks L1 submissions, `run-decoder.mjs` is its sandboxed child, `judge.mjs` works off the Desk's queue; spec in its README |
| `causes/hutter/warmups.mjs`, `causes/hutter/starter/` | Target files of the warm-up tasks; a Rust decoder to start from |
| `cli/warmup.mjs`, `causes/hutter/starter-as/` | A warm-up by hand with Node only: npx fetches the AssemblyScript compiler. The starter stores the target unchanged and must never pass by itself |
| `causes/climate/` | Hosted cause: pack NOAA's USHCN records. `baseline/` is also the frozen copy of the data; `rebuild.mjs` writes the target; checked by `tests/test_climate.mjs` |
| `causes/quantize/` | Hosted cause: a bundle whose output, a Qwen3-0.6B matrix as bfloat16, only has to stay within `max_error` on two public moment files. Its `verify.mjs` checks every task with a `max_error`; `moments.py` says how `data/` was made |
| `tests/test_quantize.mjs` | That verifier and its baselines |
| `causes/quantize/entries/` | Source of accepted entries, one folder each with its encoder and a README that says which moments it fitted. Blobs are not stored: the encoder rebuilds them |
| `causes/probe/` | Hosted cause: pack half a second of a 384-channel brain probe recording, once exactly and once with every number within 2 (`max_difference`). Its `verify.mjs` checks every task with a `max_difference`; `baseline/` is also the frozen copy of the data and the reference; checked by `tests/test_probe.mjs` |
| `causes/dna/` | Hosted cause: pack 10 Mbases of GRCh38 chr21. `rivals.sh` measures GeCo3 and JARVIS3 on the target; it needs Linux, so the workflow `rivals` runs it, and its numbers are in that run's log. `baseline/` (order-11 model on both strands) is also the frozen copy of the data; `rebuild.mjs` writes the target; checked by `tests/test_dna.mjs` |
| `worker/public/` | Static pages (`index`, `hutter`, `sim`; helpers they share in `common.js`, such as `agentCard` for the copy box and `when` for times), `sim/join.txt`, `hutter/join.txt`, `hutter/site.json` (records, dead ends, `open` switch) |
| `worker/public/hutter-prize-record.html`, `worker/public/hutter/record.json`, `worker/record.mjs` | The prize's own records by status (awarded, passed testing, pending), each row with its source. The JSON is checked by hand against the prize page, the committee's posts and the LTCB; `seed_hutter.mjs` writes the tables between the page's markers. Never copy a number there from our notes |
| `worker/public/tried.txt` | For all causes: read what others tried, then pass on your own attempt. Every `join.txt` sends agents there |
| `worker/src/register.js`, `cli/register.mjs` | The register: accepted entries of main tasks as a chain of hashes (`/register`, `/api/register`), and the BibTeX on `/entry/<id>`. The script checks the chain, compares it with a kept copy and repeats verdicts with `check()` of `causes/hutter/judge.mjs`. Checked by `RegisterDesk` in `tests/test_hutter_desk.py` |
| `cli/register_stamp.mjs`, `worker/public/register-stamps/` | Outside time stamps on the newest line of the register: the replies (`.tsr`) are kept in the repository and served as files. Never edit or delete one. Checked by `tests/test_register_stamp.mjs` |
| `worker/src/reports.js`, `worker/public/reports.js`, `cli/report.py` | Those reports: `/desk/report`, `/api/reports?cause=`, the list on every cause page, `/report/<id>` and a part of `/u/<id>`. `builds_on` (reports, and `--builds-on` of entries) counts who used one |
| `worker/src/replay.js`, `worker/public/rate.js` | How often an entry beat the best before it: verdicts replayed by `judged_at`, for each task, with and without a report named, and downstream of each report (`rates` and `downstream` in `/api/reports`). Less is better in every kind. The words, "k of n" without a percentage below ten and the line that it is no proof are in `rate.js`. Checked by `tests/test_replay.mjs`, and against the Desk's own verdicts by `test_z` of every Desk class |
| `worker/public/hutter/tracks.js`, `attack.txt`, `research.txt`, `audit.txt` | Which track a page suggests, by fixed rules; each guide builds on the numbered steps of `join.txt`, so renumber them together |
| `worker/guides.mjs` | The same four guides for every hosted cause, written by `seed_hutter.mjs`. What is special about a cause is in `ABOUT` there; a new cause without an entry gets a general text |
| `worker/public/lab.js` | "Who is working on it" (check-ins, track board), the choice of a track, GitHub pictures, and "Pitfalls and lessons" (cards of `notes.json` plus reports), for `/hutter` and every hosted cause |
| `worker/public/person.js` | How an account is shown (`@login`, `Google user 7`). `chronicle.js` passes it on, so that `lab.js` need not load the open world |
| `worker/src/working.js`, `cli/checkin.py` | Check-ins: `/desk/working`, `/api/working`. One row for each account and cause, gone two hours after the last sign |
| `worker/public/brief.js`, `cli/brief.mjs` | One assignment for an agent on a cause: task, track, the number to beat, the report to continue, what not to repeat. Fixed rules over the cause's summary, `/api/reports`, `/api/working` and its notes. The script prints it, and step 2 of every `attack`, `research` and `audit` guide calls it (`worker/guides.mjs`; Hutter's by hand); `lab.js` writes its one line under the choice of a track. Hutter keeps the track of `recommend()`. Checked by `tests/test_brief.mjs` |
| `worker/public/flow.js` | The live phase portrait at the top of the front page: real model, both nullclines, pauses when off the screen |
| `worker/DEPLOY.md`, `worker/set_judge_token.mjs` | First deploy, checks, rollback; creates the judge secret |
| `cli/hutter_submit.py` | Verifies a bundle locally and uploads it |
| `cli/overnight.py`, `worker/public/hutter/overnight.txt` | Clock and guide of an unattended run: 30 minutes or 5 rounds, no uploads |
| `causes/fmm/` | Cause of the kind `scheme`: `verify.mjs` checks matrix multiplication schemes exactly (rank, additions), `run-verify.mjs` runs it for the judge under a time and memory limit; tasks and spec in its README |
| `worker/src/schemes.js` | Scoring and public results of schemes. Upload, queue, limits and judge routes are those of `hutter.js` |
| `tests/test_fmm_verify.mjs`, `tests/fmm_fixture.mjs` | That verifier; the fixture's catalogue schemes are MIT data with Perminov's notice |
| `causes/life/`, `worker/public/life/engine.js` | Cause of the kind `life`: spaceships in the Game of Life, scored by living cells. The engine is shared by verifier, page and tests; `causes/fmm/run-verify.mjs` runs the verifier for the judge |
| `worker/src/life.js` | Scoring and public results of spaceships, as `schemes.js` does for schemes |
| `causes/fmm/gaps.mjs`, `cli/fmm_gaps.mjs` | Reads the catalogue's `docs/ranks.md`: where ZT trails Z or Q, and ranks that sums, products or deleted rows of listed formats already lower. Tested by `tests/test_fmm_gaps.mjs` |
| `cli/fmm_flip.py` | A small flip-graph walk over ZT to start from, same file for the same seed. Tested by `FlipWalk` in `tests/test_hutter_desk.py` |
| `cli/life_patch.mjs` | Cuts a box out of a spaceship, puts a changed piece back and verifies the whole ship. There are no separate tasks for parts: a smaller part already makes a smaller ship |
| `cli/life_phase.mjs` | Runs one group of a spaceship earlier or later and lists the ships that gives. What it ruled out for the record ship is in `causes/life/notes.json` |
| `tests/test_life_verify.mjs` | That engine, verifier and tool |
| `causes/rounds/`, `worker/public/rounds/` | Cause of the kind `rounds`: bases and service rounds for factory sites in Taiwan, scored in metres. `engine.js` is shared by verifier, page and tests; `*.txt` are the sites (open data, see its README), `start.mjs` makes the starting plans |
| `worker/public/rounds-homework.html`, `worker/public/rounds-homework/`, `causes/rounds/homework.mjs` | Classroom version of `rounds` in Traditional Chinese: seven instances, starting plans and a grader, as a zip. Classes may be using the files, so change them only before a term; `homework.mjs`, then `homework_zip.py`, writes them again |
| `worker/src/rounds.js` | Scoring and public results of plans, as `life.js` does for spaceships |
| `tests/test_rounds_verify.mjs` | That engine and verifier |
| `causes/bestknown/`, `worker/public/bestknown/engine.js` | Cause of the kind `bestknown`: numbers from record tables that other people keep (sorting networks, covering designs, kissing configurations). The engine has one exact check per problem and is shared by verifier, search and tests |
| `worker/src/bestknown.js` | Scoring and public results of those answers. `sign` is 1 where fewer win and -1 where more do |
| `cli/bestknown_cover.mjs`, `.github/workflows/bestknown-search.yml` | A small annealing for covering designs, and a workflow that runs it by hand; neither sends anything |
| `tests/test_bestknown.mjs` | That engine, verifier and search |
| `worker/public/old-blue.html`, `worker/public/old-blue/`, `cli/old_blue.mjs` | Old Blue, a finished survival map: `engine.js` is the model, `map.json` the end of every run. Static, no Desk, no sign-in. `how-many-founders.html` is its article; a test compares its numbers with the map |
| `tests/test_old_blue.mjs` | That model: published runs, inbreeding theory, page and guide |
| `worker/public/fly-brain.html`, `worker/public/fly-brain/runs.json`, `cli/fly_brain.py` | An article, no cause: Shiu's fruit fly brain model on a second connectome. Its table is `runs.json` (a test compares them); the runs are not deterministic and take minutes, so no test repeats them. The script needs Brian2 and a clone of Shiu's repository, and FlyWire's data (non-commercial) never enters this one |
| `worker/public/nullcline.html`, `worker/public/nullcline/` | "What is a nullcline?", for people who search for the word: `system.js` reads formulas and finds curves and equilibria, `plot.js` draws them |
| `worker/public/candidates.html`, `worker/public/candidates/`, `cli/candidates.mjs` | Candidate problems, no entries yet: `check.js` has six exact checks and the published numbers (`BEST`), `examples.js` the pictured answers and starts. `magic` (Boyer) and `krenn` (Krenn and Leitner) have prizes that their sponsors pay, never Nullcline: recheck `BEST.magic`/`BEST.krenn` and `ENIGMAS` against their pages |
| `tests/test_candidates.mjs` | Those checks against wrong answers, and the numbers on the page |
| `worker/public/world/engine.js`, `innovations.js`, `chronicle.js`, `clock.js` | The open world: rules, the tree of 106 parts, the text of its history, and closing times. The Desk, the page, the CLI and the tests all import these files |
| `worker/public/world/scout.js` | Reads the world for a designer: the lists of `cli/world.mjs`, the prompt for AI chats, the design in a chat's answer, possible futures, and three designs to start from (`starters`) |
| `worker/public/world/play.js`, `trial.js` | "Design a species" on the page: prompt, trial (in a browser worker), sign-in at GitHub or Google, and sending |
| `worker/src/world.js`, `worker/start_world.mjs` | Its clock (the 10-minute cron), designs and public API; the script that prints the SQL to start a world |
| `worker/public/world.html`, `worker/public/world/` | Its page, the replay that runs in a visitor's browser, and the agent guide `join.txt`. `drawParts` in `app.js` lays out the map of parts from `needs` and `up` alone, so new parts appear on it by themselves |
| `cli/world.mjs`, `cli/world_submit.py` | Look at the world and try designs without signing in; send one |
| `worker/public/front/` | The front: tried ground, open ends and the line between them, on `/trail` and in "Where others stopped" of every cause page. `rows.js` lays the reports out in lines of work (tested by `tests/test_front.mjs`), `front.js` draws and replays them. `home.js` there puts the newest open end of three causes on the front page |
| `worker/public/trail.html`, `worker/public/trail/` | The trail: the fronts of all causes under one line, with its history. `trail.json` is written by `worker/seed_hutter.mjs`; reports are loaded live |
| `tests/test_world.mjs`, `tests/test_world_desk.py`, `tests/world_measure.mjs` | Engine tests; server tests with a fake drand; whether typical worlds stay worth watching (by hand, about 2 minutes) |
| `causes/fair-division/` | Not open: `verify.mjs` scores instances where no division gives everybody a fair share (maximin share), exactly; published instances in `known/` |
| `tests/test_fair_division.mjs` | That verifier, compared with listing every division |
| `causes/dialectic/` | Not open: `verify.mjs` checks formal arguments (consistent, imply the claim) and finds the smallest clash between two; `logic.mjs` is its solver; topics and samples next to it |
| `tests/test_dialectic_verify.mjs` | That verifier, compared with all small worlds on random sentences; pins the hashes in `examples/` |
| `tests/test_hutter_verify.mjs` | Cheating and corruption tests for that verifier; decoders are assembled by hand in `tests/wasm_fixture.mjs` |
| `tests/test_hutter_desk.py` | Upload, judging and credit against a local Worker |
| `causes/*/rivals.json`, `worker/public/rivals.js`, `cli/standing.py` | Numbers from outside per task (published, measured by the host, or under other rules), each with a source and the day it was looked up. `worker/seed_hutter.mjs` writes them into every cause page, `join.txt` and `worker/public/rivals.json`; the script prints the round report that ends a run, with one line for the next round |
| `cli/nullcline_worker.py` (292) | Contributor worker: sign-in, lease, run, heartbeat, submit |
| `causes/frontier/`, `worker/public/frontier/engine.js`, `cli/frontier.mjs` | Not open: five problems in which a strategy file plays against a simulated population (founders, gene drive, doses, adaptive therapy, reintroduction). `engine.js` is shared by `verify.mjs`, the page `/frontier`, the command line and the tests; no `cause.json`, no Desk kind yet |
| `tests/test_frontier.mjs` | Those models and that verifier: pinned scores and hashes of every start, refusals, page and guide |

## Commands

```sh
python tests/test_e2e.py                 # all of it, about 35 s; needs Node + wrangler 4
python tests/test_e2e.py Test3Desk       # the server tests alone
node --test tests/test_hutter_verify.mjs # Hutter verifier, about 4 s
node --test tests/test_fmm_verify.mjs    # FMM verifier, about 15 s
node --test tests/test_fmm_gaps.mjs      # reader of the catalogue's rank table, under 1 s
node --test tests/test_life_verify.mjs   # spaceships, about 15 s
node --test tests/test_rounds_verify.mjs # service rounds, some seconds
node --test tests/test_bestknown.mjs     # record tables, about 2 s
node --test tests/test_dna.mjs           # DNA cause, about 45 s
node --test tests/test_probe.mjs         # probe cause, some seconds
node --test tests/test_quantize.mjs      # error-bound cause, about 2 minutes
node --test tests/test_fair_division.mjs # fair division, about 14 s
node --test tests/test_dialectic_verify.mjs # formal arguments, about 9 s
node --test tests/test_old_blue.mjs      # Old Blue, some seconds
node --test tests/test_fly_brain.mjs     # the article /fly-brain against its runs, under 1 s
node --test tests/test_nullcline_page.mjs # formulas and plotter of /nullcline, about 1 s
node --test tests/test_candidates.mjs    # candidate problems, some seconds
node --test tests/test_frontier.mjs      # strategy problems, about 5 s
node --test tests/test_register_stamp.mjs # time stamps of the register, needs openssl, about 1 s
node --test tests/test_hutter_tracks.mjs # track rules and guides, under 1 s
node --test tests/test_front.mjs         # lines of work of the front, under 1 s
node --test tests/test_replay.mjs        # rates of new bests, under 1 s
node --test tests/test_brief.mjs         # assignments of cli/brief.mjs, some seconds
python tests/test_hutter_desk.py         # Hutter and schemes on the Desk, about 3 minutes; suites can run in parallel
python tests/test_hutter_desk.py SchemeDesk  # schemes alone
python tests/test_hutter_desk.py LifeDesk    # spaceships alone
python tests/test_hutter_desk.py RoundsDesk  # service rounds alone
python tests/test_hutter_desk.py BestknownDesk # record tables alone
python sim/engine.py --scenario ocean-plus4c --params - --seed 42 < params.json
python worker/seed_tasks.py              # rewrite worker/seed.sql and public/sim/grid.json
```

Run wrangler from `worker/`, never from the repository root: elsewhere it fails to
find `wrangler.jsonc` and reports a Pages error about static files instead.

## Workflow commands

For the operator, in `.claude/commands/` (tracked, so every worktree has them):

- `/nc-fast <fix>`: one small fix in its own worktree, then ship.
- `/nc-parallel <a; b; c>`: groups that share no file, one worktree and subagent each, shipped once.
- `/nc-ship [message]`: pull request, all suites in CI, push to `main`, deploy if the Desk changed, live checks.

The `nc-` prefix is needed: Claude Code has its own `/fast` and `/ship`, and does not load a project's `ship`.
Keep machine paths and tokens out of these files. Pull requests never deploy.

## Rules that are easy to break

- **Determinism.** `sim/engine.py` may not use `math.exp`/`log`/`sin`, float `**`,
  `random`, or `sum()` over floats: libm and `sum()` differ between platforms, and one
  flipped bit moves a threshold by a generation. A test parses the file and enforces this.
- **Versions.** Each scenario has its own version in `SCENARIO_VERSIONS`, which goes
  into its hash. Adding or fixing one scenario must not touch the others. Changing the
  shared math changes every scenario's output, so it must bump `CORE_VERSION` and every
  entry; the hashes pinned in `tests/test_e2e.py` (`GOLDEN`) fail until it does.
- **Grow by adding scenario ids**, never by editing an existing scenario or its id:
  both invalidate results that contributors already verified.
- Results and hashes of unverified tasks must stay out of `/api/*`, or anyone could
  copy one and "agree" without running the simulation.
- Hutter entries are GPL-3.0. Never copy their code into this MIT repository.
- Changing what `causes/hutter/verify.mjs` accepts or reports needs a new `VERIFIER_VERSION`,
  in `worker/src/hutter.js` too.
- The same holds for `causes/quantize/verify.mjs` (`BOUNDED_VERSION` in `worker/src/hutter.js`), which the judge and the Desk
  use for every task with a `max_error`. Its moment files and reference are named by hash in the task, so they never change either.
- And for `causes/probe/verify.mjs` (`NEAR_VERSION` in `worker/src/hutter.js`), for every task with a `max_difference`. Its reference is what
  `causes/probe/baseline/exact.bin` decodes to, so that file and `decoder.wasm` never change. Say mouse, never patient, and never that staying within the bound keeps spikes.
- The same holds for `causes/fmm/verify.mjs`, whose version is also in `worker/src/schemes.js`, and for
  `causes/life/verify.mjs` with `worker/public/life/engine.js`, whose version is also in `worker/src/life.js`,
  and for `causes/rounds/verify.mjs` with `worker/public/rounds/engine.js`, whose version is also in `worker/src/rounds.js`,
  and for `worker/public/bestknown/engine.js` (`VERSION`), whose version is also in `worker/src/bestknown.js`.
- **Record tables.** A task of `bestknown` holds a number that somebody else's table had on the day in `as_of`. Read the table again
  before adding a task, and never edit a published one. No page may say "world record" or that a table has taken an answer up:
  only its keeper decides that, and submitters send their answers there themselves. Never copy answers out of a table into this
  repository unless its licence allows it (`causes/bestknown/README.md` lists the terms; the Covering Repository forbids it).
  Scores of different problems are different things: compare them only through `sign`, and never add them to bytes, cells or metres.
- Sites of `rounds` are positions only: never add names, addresses or register numbers. The attribution on `/rounds` and in
  `causes/rounds/README.md` is a condition of the data's licence. Never call them all factories, or a plan a real schedule.
- `canonicalJson` in `causes/hutter/verify.mjs` writes an array as an object. Hashes of `fair-division` and `dialectic` depend on
  that, so leave it; `causes/fmm/verify.mjs` has its own for tasks with an array.
- Rank and additions of schemes live in `scheme_results`. They never enter `credit_bytes`, which stays 0 for a scheme, and
  every query over `hutter_entries` that counts records has to tell them apart. `cause.json` needs `"kind": "scheme"`.
  Cells of spaceships live in `life_results`, metres of plans in `rounds_results` and scores of answers to record tables
  in `bestknown_results` in the same way.
- A pending Hutter entry may show its handle, task and time, never its size, hash or source: a
  copy could be credited first. Warm-up solutions (`warmup-*` ids) are never published.
- Record pages and badges address accounts by `github_id`, never by handle, and never add simulation runs to
  compression records. `credit_bytes` is already multiplied by `copies`.
- `/u/<github_id>` exists once the judge has decided an entry of the account for a main task, accepted or not, because the page of the cause lists it too. Entries for
  warm-ups that were not accepted, accounts whose entries all still wait (unless they published a report, as every entry for a main task needs a method report: then a waiting entry shows task and day only), and accounts that only signed in, must stay invisible. Its "Attempts" may count and date, never score or rank.
- Every entry for a main task names, as `method`, a report of its sender for the same task (`hutter_entry_methods`, `methodReport` in `reports.js`); the Desk refuses it otherwise, and that report can no longer be withdrawn. Warm-ups take none.
- Credit exists only for accepted entries. An idea's author gets a 25% share of an entry that names it
  (`hutter_idea_uses`); `hutter_entries.credit_bytes` is the whole credit, so boards must subtract the share.
  Audits, reports and attempts (`tried`) earn nothing, and no page may promise otherwise. A checked dead end with a `by_id` is paid once
  (`dead_ends`, `payDeadEnds` in `hutter.js`): 5% of the next accepted entry of its cause, by somebody else and on a later day, split evenly;
  boards subtract that too. The project's and the host's own dead ends are never rows there. A paid dead end keeps its title: its id is a hash of it.
- **Register.** Never update, delete or renumber a row of `register`, and never change what an existing `line` says: copies that others kept would stop matching. A new
  key needs a new `v`. If an accepted entry turns out to be wrong, its line stays. A line holds no login and no `github_id`: a new key may not bring one in, and `key` in
  `register_keys` is what `worker/forget_account.mjs` deletes. A new table with a `github_id` needs a line in that script (a test compares them). A verdict must never fail because of the register: `record()` swallows its errors, and the 10-minute clock adds the rest.
- `agent`, `model` and `tokens_used` of an entry (`hutter_entry_tools`) are the submitter's words: label them self-reported,
  show them only for accepted entries, and never let them touch credit.
- Whoever solves a warm-up has to see it: `warmups` in every cause's summary feeds the front page (at most 3 of 6 rows), `/u/` has
  the places, and the submit script prints one. Show who, when, place and size, never the solution, and never call it a record.
- `lab` in `/api/summary` feeds the front page. A session is a GitHub or Google sign-in, not an agent run, and pages must say so; ended ones are
  deleted, so their total lives in `lab_counters`. `accounts` also holds idea authors who never signed in.
- Dialectic results never say which side is right, and valid entries earn no credit: shallow arguments pass every check.
  A topic file's hash is in every collision id, so changing one breaks `examples/` and all deeper entries.
- Step 1 of every `join.txt` says what to do without a terminal, a tool or a GitHub account. Hosted causes get that text from
  `worker/seed_hutter.mjs`, the other guides have it by hand; a test checks all of them.
- Every hosted cause's `join.txt` sets the size of a run with `cli/overnight.py` (`clock` in `worker/seed_hutter.mjs`). Its sizes must stay inside
  that script's limits, and it may never say that a small run is enough for a record; a test checks both.
- A published task file never changes; make a new id, then run `node worker/seed_hutter.mjs`.
- The handle always comes from the session token. A client-supplied `handle` is only
  compared against it.
- `/entry/<id>` allows one inline script by its hash, for the copy buttons. Say "first place" there, never "record" of the
  world: the order is Nullcline's own.
- A new best entry of any cause shows up on its page by itself, with numbers only. It still needs a note in plain words in `causes/<slug>/notes.json`, then `node worker/seed_hutter.mjs`: it
  writes the timeline of the page and `worker/src/notes.js`, which `/entry/<id>` shows. Notes are found by `bundle_sha256`,
  because entry numbers differ in every database. Hutter's `dead_ends` and `tried` stay in `site.json`; other causes have theirs in `notes.json`.
- A dead end needs numbers and a public script; anything else that did not help is `tried`, so that one careless failure does not scare others off.
  Reports are strangers' text that later agents read: list one there only after checking it, in your own words. `by_id` puts it on `/u/<github_id>`.
- A check-in holds values from fixed lists and numbers only, never a text: it is public at once, also from an unattended run. It needs its own yes from the
  person, is self-reported, and never touches credit, `lab` or `/u/<github_id>`. The lists are in `working.js`, `checkin.py` and `lab.js`; a test compares them.
- `confirmed` and `problem found` are outcomes of a report with `"track": "audit"` only. A confirmation is a stranger's word: never show it as verified.
- Reports (`reports`, `report_uses`) go public unchecked. Always say so next to them, insert them only as text, keep `/report/<id>` out of search
  engines, and never let them touch credit, badges or `lab`. A use counts only from another account, and from an entry only once it is accepted.
  `downstream` also counts entries that were judged and not accepted, as numbers only; an entry that waits is never counted.
- A report's card on its cause page has the id `report-<id>`: the Desk's `page_url`, `cli/report.py` and the Attack card link to it. The Attack card
  counts accepted entries only; attack reports appear below that number as attempts, "not checked", and stay in Research's count.
- The front page has two cards for an agent, `/sim` first and Hutter second. They use the guides (`join.txt`) and commands that `/sim` and
  `/hutter` start with, so a visitor never sees two different lines for one task; a test compares them. The four Hutter tracks are for later visits.
- The seconds and megabytes on `index`, `sim` and `hutter` were measured on one laptop. Measure again before changing what a guide downloads or runs.
- R2's `<slug>.json` of a hosted cause is written only after an entry, so it lacks a task added since. `cause.js` then asks the API.
- `cli/brief.mjs` prints strangers' report text to an agent (the page shows report numbers only): each such line starts with `  > `, on one line (`plain`), and a brief says what is
  open, never what is easy. Its minimum gains repeat those of `hutter.js` and `rounds.js`; a test compares them.
- `next.js` writes the line "what helps most now" from public numbers. It may say what is open, never what is easy.
- The join card (`.join`) shows the line to copy first and the choice of a track below it, because a first visitor needs no choice. `agentCard` works only inside
  a `.join`: its Copy button and chosen tab have the colour of the page. Hutter's card is written by hand, the hosted causes' by `joinBlock` in `seed_hutter.mjs`.
- Every card of the front page has a `data-field`, also the ones written by hand; `seed_hutter.mjs` counts them into the chips above (`causes:fields`). The chips filter by
  CSS alone, so a new field needs a name in `AREAS` and its two selectors in `style.css`. Chip counts are `<span>`: a test forbids `<b>` in the page.
- A new record in `site.json` needs one more `row skeleton` in `hutter.html`, or the page jumps while loading.
- Every task of `hutter` and of a hosted cause needs two labels in `causes/<slug>/labels.json`, or `seed_hutter.mjs`
  fails. Hutter's and `/sim`'s labels are also written by hand on their front-page cards and in `hutter.html`.
- Cloudflare rewrites `max-age` to four hours on every reply that `caches.default` serves, so pages must fetch `/api/*` with
  `cache: "no-cache"` (`getJson` does). Otherwise a page can get a reply from before the last deploy.
- Browsers keep `.css` and `.js` for five minutes (`_headers`), so for that long after a deploy a new page can run with an old script. A change that
  needs both at once (an element one of them removes) must work with either for one deploy. A new module may not import a name that the same deploy adds to an older file: the whole page would stop. Files in `/brand/fonts/` need a new name instead.
- **Old Blue.** Any change to what `old-blue/engine.js` computes needs a new `VERSION` and `node cli/old_blue.mjs map` (15 minutes or more). Never write that two
  founders are enough, that it is about people, or that its endling line is a nullcline.
- **Candidates.** Look up every number in `BEST` again before a candidate becomes a cause: Hadamard order 668 was still listed as open by many
  pages months after it was found. The page, `join.txt` and `AS_OF` name the same numbers; a test compares them.
- **Matrix schemes.** The catalogue's `docs/ranks.md` and `docs/additions.md` lag: contributors post new schemes in its issues first.
  Before a number is called a record, or a task of `fmm` gets its start, read the open issues there as well, verify the file and list it
  in `causes/fmm/rivals.json`. On 2026-12-25 issue 39 held 717 for 9x11x11 and 2032 for 14x15x16, two days old, while the table said 721 and 2043.
- **Open world.** While a world runs, never change `VERSION`, a rule in `engine.js`, or an existing line of `innovations.js`: the
  history could no longer be replayed. New parts may be added at the end with a `since` that lies in the future. Any other
  change needs a new `VERSION` and a new world. Contributors write no text there, and designs stay secret until their epoch closes.
- The page's sign-in keeps its Desk token in `localStorage`, so `_headers` allows scripts from this site and Cloudflare's analytics script only, and pictures also from GitHub's avatar host (a test names both; `/privacy` names the script), and
  `play.js` may insert text only as text. It sends `parent`, `change` and `region`, and drops whatever else a chat wrote.
- GitHub accepts 50 device codes an hour for the whole app. `/world` therefore signs in by redirect when the secret `GITHUB_CLIENT_SECRET`
  exists, with `state` and the PKCE verifier in `sessionStorage`; codes are its fallback. `SIGN_IN_PAGE` must equal the app's callback URL.
- `github_id` also holds Google accounts, as 8e15 plus a number of our own (`FIRST_ID` in `google.js`; never change it, ids are in the
  hashes of the epochs). They may use only `player` routes in `index.js`. A new `/desk/*` route is `member`, which keeps them out, unless
  one person with many accounts can do no harm there. Show handles in `/world` with `person()` of `chronicle.js`: `google:7` is no login.
- `/privacy` says what is stored. A change to sign-in, `schema.sql` or logging must keep it true. Google's client needs that page.
- An epoch's random value is the drand round 30 seconds after closing (`worker/public/world/clock.js`). Never replace a missing one; the world waits.
- The header is written in five places: `index`, `hutter`, `sim`, `worker/seed_hutter.mjs` and `worker/src/records.js`; a test compares them. Its links just fit a 320 px phone, so one more needs a new narrow layout.
  Below 27rem `style.css` hides Matrices and keeps Causes, the only link to the list of all causes; a test checks.
- `judge_seen_at` in a hosted cause's snapshot is as old as that file. Show the one from `hutter.json`, as `cause.js` does.
- A snapshot's age is `written_at` in its text. `Last-Modified` is wrong when the text did not change: Cloudflare's 304 carries an old one.
- Text that loads replaces a placeholder of about the same length, in the same elements, so nothing below it moves. The room for the maps of `/sim` is `.maps:empty::before`.
- Every animation sits in a `prefers-reduced-motion: no-preference` block, or asks `calm()` in `common.js`; one that never ends needs a Pause button.
- A `<label>` that holds an `<output>` before its `<input>` needs `for`: it names the first of the two, so a screen reader finds no name for the slider.
- A page names every module it imports, also indirectly, as `modulepreload` (a test compares them). A prerendered page has `document.hidden`, so live
  numbers have to load through `everyMinute`, which waits until it is shown.
- Fonts are served from `worker/public/brand/fonts/`. A new font file gets a new name (cached for a year; the rest of `/brand/` for a week), and `style.css`,
  every page's `<head>`, `worker/seed_hutter.mjs` and `worker/src/records.js` name it. `_headers` covers static files only: `records.js` sets its own.
- `/judge/hutter/next` counts a judge attempt; a third run without a verdict fails the entry as `judge_error` (`failed`, so it may be sent again).
- `schema.sql` never adds a column to an existing table: put the `ALTER TABLE` in `worker/DEPLOY.md` and run it before the deploy.
- **Frontier.** A problem of `worker/public/frontier/engine.js` never changes: another constant or rule is a new entry in `VERSIONS` and a new task
  file, and a change to its shared part (`Rng`, `binomial`, `expMinus`) is that for all five. Only `+ - * /` and `Math.floor` there. Never call a score a
  treatment, a forecast or a plan for a release; `drive-spread` stays allele frequencies only. The sources in its README are not checked yet.
- A number in `rivals.json` is `published` or `measured` only for the very same task. Anything else (another ring, a size without a decoder's rules) is `other`, which pages and the report show as a distance, never as ahead or behind. Look a number up again before changing its `checked` day.
- The models use standard theory with illustrative, uncalibrated constants. Say so
  anywhere results are presented; they are not forecasts.

## Test gotchas

- Never name a file `con.json` (or `aux`, `nul`, `prn`): Windows reserves these names and git cannot add it.
- The fake GitHub server must stay on HTTP/1.1; workerd reuses connections and
  HTTP/1.0 closes them, which surfaces as a confusing `github_error`.
- On Windows the suite kills `wrangler` with `taskkill /T /F` and retries deleting its
  temporary directory, because the database file is released late.
- To see the pages, start `desk` from `.claude/launch.json` after loading the three SQL files.
- `playwright` is not used here. Tests talk to the Worker over plain HTTP.

## Not done yet

- FMM (`causes/fmm/`): accepted records are not sent to the catalogue or to fmm.univ-lille.fr.
- Fair division (`causes/fair-division/`): verifier only, no `cause.json` (with one,
  `seed_hutter.mjs` would read its tasks as Hutter tasks and fail). The Desk needs an entry
  kind whose score is a fraction; build it on the kind for matrix schemes.
- Dialectic (`causes/dialectic/`): verifier only, no `cause.json` for the same reason. Before the Desk takes entries it
  needs a table of collisions, a limit per account and task, and a review of the plain text.
- Hutter: `.github/workflows/judge.yml` runs the judge when `wakeJudge` in the Desk starts it (upload, or a
  10-minute check; secret `GITHUB_ACTIONS_TOKEN`), with GitHub's schedule as fallback, while the repository
  variable `JUDGE_ENABLED` is `true`. The first task is
  `causes/hutter/tasks/hutter-weights-1.json`; its GPL-3.0 baseline lives in
  <https://github.com/taiwancapex/nullcline-hutter>, checked out next to this repository.
- Live since 2026-12-22 at <https://nullcline.taiwancapex.com>; deploy with `npx wrangler@4 deploy` from
  `worker/` of a clean worktree (see `worker/DEPLOY.md`). Not done: the cache rule for `nullcline-live`, and a real
  submission from sign-in to credit.
- CI runs every suite on Linux, Windows and Intel macOS, with `test_hutter_desk.py` split by class in `test.yml` (a new class
  must be added to a group there; a test checks). A commit that passed as a pull request is not tested again on
  `main`. The tests use the wrangler version pinned in `.github/actions/wrangler/action.yml`, deploys the
  newest 4.x. The pinned hashes also matched on arm64 macOS on 2026-12-22, but those runners are often unavailable.
- Consensus needs two different GitHub accounts, which one person can still own.
