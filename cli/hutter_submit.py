#!/usr/bin/env python3
"""Verify a Hutter bundle, a matrix scheme, a spaceship, a plan of rounds or an answer to a record table on this
computer, then upload it to the Desk.

    python cli/hutter_submit.py --desk URL --task hutter-weights-1 \\
        --decoder d.wasm --blob b.bin --source-url https://github.com/you/your-decoder
    python cli/hutter_submit.py --desk URL --cause fmm --task fmm-4x4x4-zt --scheme s.json
    python cli/hutter_submit.py --desk URL --cause life --task life-slope-3 --pattern ship.rle
    python cli/hutter_submit.py --desk URL --cause rounds --task rounds-taiwan --plan plan.json
    python cli/hutter_submit.py --desk URL --cause bestknown --task sorting-17 --answer answer.json
    python cli/hutter_submit.py --desk URL --status 12

Needs Node 22.13 or later. Verified bundles and the source link become public, except
for warm-up tasks. Warm-ups, schemes, spaceships, plans and answers need no source link.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time

import nullcline_worker as nc
import standing

CAUSES = os.path.join(nc.HERE, "..", "causes")
SCHEME_TASK = ("id", "n", "ring", "baseline_rank", "baseline_additions", "source")  # the fields of its file
LIFE_TASK = ("id", "step", "baseline_cells", "source")
ROUNDS_TASK = ("id", "sites", "sites_sha256", "bases", "max_stops", "baseline_metres")
ROUNDS_MIN_GAIN = 100  # metres, as in worker/src/rounds.js
BESTKNOWN_TASK = ("id", "problem", "params", "goal", "baseline", "source", "as_of")
BOUNDED_TASK = ("id", "rows", "cols", "target_bytes", "reference_sha256", "moments_sha256", "max_error",
                "baseline_bytes", "copies", "max_memory_mib", "max_seconds")  # a bundle within an error bound
NEAR_TASK = ("id", "target_bytes", "reference_sha256", "max_difference",
             "baseline_bytes", "copies", "max_memory_mib", "max_seconds")  # numbers close to a reference


def score(rank, additions):
    return "%d multiplications%s" % (rank, "" if additions is None else ", %d additions" % additions)

TOOL = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._:+/()-]{0,39}")  # as in worker/src/hutter.js
MAX_TOKENS = 10 ** 10  # as in worker/src/hutter.js


PASS_ON = ("What you tried can still help the next one: https://nullcline.taiwancapex.com/tried.txt says how to pass it on "
           "with cli/report.py.")


def show(e):
    """Prints what the Desk says about one of your entries."""
    print("Entry %d, %s: %s%s, %d bytes" % (e["entry_id"], e["task_id"], e["status"],
          " (%s)" % e["reason"] if e["reason"] else "", e["total_bytes"]))
    if e["credit_bytes"]:
        print("Credit: %d bytes%s" % (e["credit_bytes"] - e["idea_credit_bytes"],
              ", and %d for the author of idea #%d" % (e["idea_credit_bytes"], e["idea"])
              if e["idea_credit_bytes"] else ""))
    if e.get("rank") is not None:
        print("Measured: " + score(e["rank"], e["additions"]))
        print("Credit: %d multiplications and %d additions saved" % (
            e["saved_multiplications"], e["saved_additions"]) if e["status"] == "verified" else "No credit")
    if e.get("cells") is not None:
        print("Measured: %d cells, moves (%d, %d) in %d generations" % (e["cells"], e["dx"], e["dy"], e["period"]))
        print("Credit: %d cells saved" % e["saved_cells"] if e["status"] == "verified" else "No credit")
    if e.get("score") is not None:
        print("Measured: %d %ss" % (e["score"], e["unit"]))
        print("Credit: %d past the best before it" % e["saved_score"] if e["status"] == "verified" else "No credit")
    if e.get("metres") is not None:
        print("Measured: %d metres in %d rounds" % (e["metres"], e["rounds"]))
        print("Credit: %d metres saved" % e["saved_metres"] if e["status"] == "verified" else "No credit")
    if e.get("warmup_place"):
        print("\nWARM-UP SOLVED: %s. Your solution stays private; your place is on your public page." % e["warmup_place"])
        print("Next: node cli/warmup.mjs %s" % ("warmup-2-rule110" if e["task_id"] == "warmup-1-squares" else "warmup-1-squares"))
    if e.get("entry_url"):
        print("\n%s for %s on Nullcline: %s. %s." % (
            "NEW RECORD" if e["first_place"] else "ACCEPTED, and improved on since,", e["task_id"], e["gain"], e["overtook"]))
        print("Share your record: " + e["entry_url"])
        print("Next: another accepted entry needs %s." % e["next"])
        print(nc.STAR)
    if e.get("profile_url"):
        print("\nYour public page: %s\nBadge for a GitHub README:\n%s" % (e["profile_url"], e["badge_markdown"]))


def wait_for_verdict(desk, entry_id, seconds):
    """The entry once it is judged, or None if that takes longer."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        time.sleep(min(5, max(0, deadline - time.monotonic())))
        e = desk.call("GET", "/desk/hutter/entry", {"id": entry_id})
        if e["status"] not in ("uploading", "pending"):
            return e
    return None


def main(argv=None):
    ap = argparse.ArgumentParser(description="Submit a Hutter bundle")
    ap.add_argument("--desk", required=True)
    for name in ("task", "decoder", "blob", "source-url"):
        ap.add_argument("--" + name)
    ap.add_argument("--scheme", help="file of a matrix scheme, instead of --decoder and --blob")
    ap.add_argument("--pattern", help="RLE file of a spaceship, instead of --decoder and --blob")
    ap.add_argument("--plan", help="JSON file of service rounds, instead of --decoder and --blob")
    ap.add_argument("--answer", help="JSON file of an answer to a record table, instead of --decoder and --blob")
    ap.add_argument("--method", type=int, metavar="REPORT",
                    help="number of your own report on this task that says how you made the entry; required except "
                    "for warm-ups. Publish it first with cli/report.py, as tried.txt says")
    ap.add_argument("--idea", type=int, metavar="ISSUE",
                    help="number of the idea you built on; its author gets 25%% of the credit")
    ap.add_argument("--builds-on", metavar="REPORTS", help="numbers of the reports you built on, such as 12,15; "
                    "their authors see that their work was used")
    for name in ("agent", "model"):
        ap.add_argument("--" + name, help="the %s that made this entry, optional; shown publicly as "
                        "self-reported" % name)
    ap.add_argument("--tokens", type=int, help="tokens spent on this entry alone, optional; added to a public "
                    "total that is marked self-reported. Leave it out if you do not know the number")
    ap.add_argument("--cause", help="slug of a hosted cause; leave out for Hutter")
    ap.add_argument("--status", type=int, metavar="ENTRY", help="show one of your entries and stop")
    ap.add_argument("--wait", type=int, default=100, metavar="SECONDS",
                    help="how long to wait for the judge after an upload (default 100, 0 to leave at once)")
    a = ap.parse_args(argv)
    desk = nc.Desk(a.desk)
    if a.status is not None:
        try:
            nc.sign_in(desk)
            e = desk.call("GET", "/desk/hutter/entry", {"id": a.status})
        except nc.DeskError as err:
            print("Desk error: %s" % err, file=sys.stderr)
            return 1
        show(e)
        standing.show(desk, a.cause, e["task_id"])
        return 0
    single = a.scheme or a.pattern or a.plan or a.answer  # one file with a score of its own, not a decoder and its data
    if single and (a.decoder or a.blob or a.idea or [a.scheme, a.pattern, a.plan, a.answer].count(None) < 3):
        ap.error("--scheme, --pattern, --plan and --answer go alone, without --decoder, --blob and --idea")
    if not (a.task and (single or (a.decoder and a.blob))):
        ap.error("--task is required, with --decoder and --blob, or with --scheme, --pattern, --plan or --answer")
    if not a.source_url and not single and not a.task.startswith("warmup-"):
        ap.error("--source-url is required, except for warm-ups, schemes, spaceships, plans and answers")
    for name in ("agent", "model"):
        if getattr(a, name) and not TOOL.fullmatch(getattr(a, name)):
            ap.error("--%s takes up to 40 letters, digits, spaces and . _ : + / ( ) -" % name)
    if a.task.startswith("warmup-"):
        if a.method:
            ap.error("--method is for main tasks; a warm-up takes none")
    elif not a.method or a.method < 1:
        ap.error("--method is required: publish a report that says how you made this entry with cli/report.py "
                 "(\"stopped\": \"new best\" if you expect one), then pass its number")
    if a.builds_on and not re.fullmatch(r"[1-9]\d{0,9}(,[1-9]\d{0,9}){0,4}", a.builds_on):
        ap.error("--builds-on takes the numbers of at most five reports, with commas between them")
    if a.tokens is not None and not 0 <= a.tokens <= MAX_TOKENS:
        ap.error("--tokens takes a whole number from 0 to %d" % MAX_TOKENS)

    try:
        tasks = {t["id"]: t for t in desk.call(
            "GET", "/api/cause" if a.cause else "/api/hutter",
            {"slug": a.cause} if a.cause else None)["tasks"]}
    except nc.DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    if a.task not in tasks:
        ap.error("the desk has no task %r; it has: %s" % (a.task, ", ".join(sorted(tasks))))
    task = tasks[a.task]
    takes = "--scheme" if "ring" in task else "--pattern" if "step" in task else (
        "--plan" if "max_stops" in task else "--answer" if "problem" in task else "--decoder and --blob")
    if takes != ("--scheme" if a.scheme else "--pattern" if a.pattern else "--plan" if a.plan else (
            "--answer" if a.answer else "--decoder and --blob")):
        ap.error("the task %s takes %s" % (a.task, takes))
    bounded, near = "max_error" in task, "max_difference" in task
    folder = "fmm" if a.scheme else "life" if a.pattern else "rounds" if a.plan else (
        "bestknown" if a.answer else "quantize" if bounded else "probe" if near else "hutter")
    fields = SCHEME_TASK if a.scheme else LIFE_TASK if a.pattern else ROUNDS_TASK if a.plan else (
        BESTKNOWN_TASK if a.answer else BOUNDED_TASK if bounded else NEAR_TASK if near else None)
    with tempfile.TemporaryDirectory() as tmp:
        task_file = os.path.join(tmp, "task.json")
        with open(task_file, "w", encoding="utf-8") as f:
            json.dump({k: task[k] for k in fields} if fields else task, f)
        check = subprocess.run(
            ["node", os.path.join(CAUSES, folder, "verify.mjs"), "--task", task_file]
            + ([takes, single] if single else ["--decoder", a.decoder, "--blob", a.blob]),
            stdout=subprocess.PIPE)
    if check.returncode == 2 or not check.stdout:
        return 1
    local = json.loads(check.stdout)
    if check.returncode:
        print("Not submitted: %s %s" % (local["verdict"], local.get("reason", "")), file=sys.stderr)
        if local["verdict"] == "no_gain" and not a.task.startswith("warmup-"):
            print(PASS_ON, file=sys.stderr)
            standing.show(desk, a.cause, a.task)
        return 1
    result = local["result"]
    if a.scheme:
        rank, best = result["rank"], task["best_rank"]
        # The verifier compares with the start; somebody may have done better since.
        if not task["warmup"] and (rank > best or (rank == best and (
                task["best_additions"] is None or result["additions"] >= task["best_additions"]))):
            print("Not submitted: %s does not beat the best entry, %s" % (
                score(rank, result["additions"]), score(best, task["best_additions"])), file=sys.stderr)
            print(PASS_ON, file=sys.stderr)
            standing.show(desk, a.cause, a.task, (rank, result["additions"] if task["best_additions"] is not None else None))
            return 1
        print("Verified here: " + score(rank, result["additions"]), flush=True)
    elif a.pattern:
        if not task["warmup"] and result["cells"] >= task["best_cells"]:
            print("Not submitted: %d cells do not beat the best ship, %d" % (
                result["cells"], task["best_cells"]), file=sys.stderr)
            print(PASS_ON, file=sys.stderr)
            standing.show(desk, a.cause, a.task, (result["cells"], None))
            return 1
        print("Verified here: %d cells, moves (%d, %d) in %d generations" % (
            result["cells"], result["dx"], result["dy"], result["period"]), flush=True)
    elif a.plan:
        if not task["warmup"] and result["metres"] > task["best_metres"] - ROUNDS_MIN_GAIN:
            print("Not submitted: %d metres are not at least %d shorter than the best plan, %d" % (
                result["metres"], ROUNDS_MIN_GAIN, task["best_metres"]), file=sys.stderr)
            print(PASS_ON, file=sys.stderr)
            standing.show(desk, a.cause, a.task, (result["metres"], None))
            return 1
        print("Verified here: %d metres in %d rounds" % (result["metres"], result["rounds"]), flush=True)
    elif a.answer:
        fewer = task["goal"] == "min"
        if not task["warmup"] and (result["score"] >= task["best_score"] if fewer else result["score"] <= task["best_score"]):
            print("Not submitted: %d %ss do not beat the best answer, %d" % (
                result["score"], task["unit"], task["best_score"]), file=sys.stderr)
            print(PASS_ON, file=sys.stderr)
            return 1
        print("Verified here: %d %ss" % (result["score"], task["unit"]), flush=True)
    else:
        print("Verified here: %d bytes in total" % result["total_bytes"], flush=True)

    decoder = b""
    if not single:
        with open(a.decoder, "rb") as f:
            decoder = f.read()
    with open(single or a.blob, "rb") as f:
        bundle = decoder + f.read()
    try:
        nc.sign_in(desk)
        reply = desk.call("POST", "/desk/hutter/submit", {
            "task": a.task, **({} if single else {"decoder_bytes": len(decoder)}),
            "sha256": hashlib.sha256(bundle).hexdigest(), "source_url": a.source_url or "",
            **{k: getattr(a, k) for k in ("method", "idea", "builds_on", "agent", "model") if getattr(a, k)},
            **({} if a.tokens is None else {"tokens": a.tokens})},
            raw=bundle, attempts=1)
    except nc.DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    print("Uploaded as entry %d. It counts once the judge has confirmed it. To check, run this with "
          "--desk %s --status %d" % (reply["entry_id"], desk.base, reply["entry_id"]), flush=True)
    if a.wait > 0:
        print("Waiting up to %d seconds for the judge." % a.wait, flush=True)
        try:
            e = wait_for_verdict(desk, reply["entry_id"], a.wait)
        except nc.DeskError as err:  # the upload itself has arrived
            print("Could not ask for the result: %s" % err, file=sys.stderr)
            return 0
        if e:
            show(e)
            standing.show(desk, a.cause, a.task)
        else:
            print("Not judged yet. Use the command above later.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
