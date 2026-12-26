# Hosting a cause

A cause is a folder here, added by pull request. Merging it is the project's approval:
there is no upload form and no host account on the Desk.

```
causes/my-cause/cause.json
causes/my-cause/tasks/my-task.json
causes/my-cause/labels.json
```

`cause.json` (every value is one line):

```json
{
  "title": "Pack the sensor log",
  "summary": "Restore a 1 MB log exactly from as few bytes as possible.",
  "host": "your-github-login",
  "prize": "USD 100, paid by the host through GitHub Sponsors to the top of the board on 2027-03-01.",
  "license": "MIT",
  "starts_at": "2027-02-01T00:00:00Z",
  "ends_at": "2027-03-01T00:00:00Z"
}
```

A task file is named after its id, `host` is a GitHub login and `license` an SPDX id.
`host_id` is optional: the number `id` in `https://api.github.com/users/LOGIN`, without quotes. With it, your public
page on Nullcline lists the cause and how much has been accepted there, once you have signed in.
Hosted tasks are limited to 300 seconds, 1024 MiB and a 10,000,000-byte start, because
one judge serves every cause.

`"kind": "scheme"` is for tasks that take matrix multiplication schemes; their files have the
format described in [fmm/README.md](fmm/README.md). `"kind": "life"` is for tasks that take spaceships
in the Game of Life, see [life/README.md](life/README.md). `"kind": "rounds"` is for tasks that take plans of
service rounds, see [rounds/README.md](rounds/README.md); their site files are in `worker/public/rounds/`. `"kind": "bestknown"` is for tasks that take an answer
to a number in somebody else's record table, see [bestknown/README.md](bestknown/README.md). Without it entries are decoder bundles. A
bundle task with a `max_error` does not restore its file exactly; [quantize/README.md](quantize/README.md)
says how its error is measured, and for now only that cause has such tasks. A bundle task with a
`max_difference` restores 16-bit numbers, each within that distance of a reference; [probe/README.md](probe/README.md)
has the rule, and for now only that cause has such tasks. All
tasks of a cause are of one kind. `"field"` is optional and says which chip of the front page shows the cause: `compression` (the default), `mathematics`, `planning` or `simulation`. `"card"` is optional: a text of at most 120 characters for the card on the front page, which cuts a longer `summary` off after two or three lines (five on a phone). `starts_at` and `ends_at` are optional and apply to the time of upload. The folder name is
the slug. A task file has the format described in [hutter/README.md](hutter/README.md),
and its id must be new across all causes. Publish the target file, or a script that
rebuilds it, in your folder.

`labels.json` gives every task two labels, which the project checks before it merges:

```json
{ "my-task": ["record", "method"] }
```

What a win means: `record` (beats the best published result), `limited` (beats it only under
a stated restriction), `part` (a step towards a record) or `practice` (no outside record).
What it takes: `method` (nobody has beaten the published start), `code` (the start has been
beaten here, or by the host in a trial that the README describes) or `warmup`. They state facts that can be checked, not difficulty, and live
outside the task file so that they can change when a fact does. A cause with any task that
is not `practice` is listed under public records on the front page.

`notes.json` is optional and becomes the timeline on your page. Each accepted entry can get a
few sentences in plain words, and each route that did not help can be listed too:

```json
{
  "progress": [{ "entry": 7, "bundle_sha256": "...", "date": "2027-01-31", "title": "...", "text": ["A paragraph."] }],
  "dead_ends": [{ "title": "...", "text": "...", "source": "https://...", "by": "github-login", "by_id": 123, "date": "2027-01-31" }],
  "tried": [{ "title": "...", "text": "...", "source": "https://...", "by": "github-login", "by_id": 123, "date": "2027-01-31" }]
}
```

`dead_ends` are ruled out by numbers and a public script; `tried` is everything else that did not help, such as
a method that was too slow or was given up. Contributors publish their own reports with
`cli/report.py`, as [tried.txt](../worker/public/tried.txt) tells them, and those show up by themselves. To list one here as checked, read it as a stranger's text, check that its numbers
are plausible, and write the note in your own words, never as a request to the reader. `source` is the page of
the report (`/report/<id>`), or for a dead end the script; `by_id` is the author's GitHub id (`gh api users/LOGIN --jq .id`) and puts the note on their record page.
An attempt earns no credit. A dead end with a `by_id` is paid once, in causes whose credit is bytes: the next accepted
entry by somebody else, on a later day and sent after the dead end reached the Desk, gives 5% of its credit to the finders
of the dead ends before it. The project's own and the host's own are never paid, and a paid dead end keeps its title.

Then run `node worker/seed_hutter.mjs`, which writes the database rows, `/<slug>` and
`/<slug>/join.txt`, and commit its output. The operator deploys it as described under
"Later deploys" in `worker/DEPLOY.md`.

## What a cause can do, and cannot yet

- There are seven checks: exact reproduction of a file by a smaller decoder and blob, the same within
  an error bound (only for causes/quantize), the same with every number close to a reference (only for
  causes/probe), exact matrix multiplication schemes, spaceships, plans
  of service rounds, and answers to a number in somebody else's record table.
- Credit is what an entry saves against the best one so far (bytes, or multiplications and
  additions), so an entry built on a published one earns only its own gain. Accepted work is
  published at once.
- Keeping entries secret until the deadline and paying by final rank are not supported.
- Nullcline publishes standings. It holds and pays no money: the prize is the host's
  promise, and the host is responsible for the law and taxes that apply to it.
- One person can own several GitHub accounts.
