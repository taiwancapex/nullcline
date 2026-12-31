#!/usr/bin/env python3
"""Hutter and scheme uploads, judging and credit against a real local Worker:
python tests/test_hutter_desk.py   (about 3 minutes; needs Node 24 and wrangler 4)
"""
import base64
import glob
import hashlib
import html
import http.client
import importlib.util
import json
import math
import os
import random
import re
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib
from xml.etree import ElementTree

import test_e2e as e2e

JUDGE_TOKEN = "judge-token-for-tests-0123456789abcdef"
JUDGE = os.path.join(e2e.ROOT, "causes", "hutter", "judge.mjs")
SUBMIT = os.path.join(e2e.ROOT, "cli", "hutter_submit.py")
SOURCE = "https://example.com/source"
TASK = {"id": "fixture-fill", "target_sha256": hashlib.sha256(b"A" * 100000).hexdigest(),
        "target_bytes": 100000, "baseline_bytes": 1000,
        "copies": 2, "max_memory_mib": 1, "max_seconds": 2}
TASKS = [(t, json.dumps(t, sort_keys=True, separators=(",", ":")))
         for t in (TASK, dict(TASK, id="warmup-fixture", copies=1))]

SLOW = dict(TASK, max_seconds=30)
SLOW_TEXT = json.dumps(SLOW, sort_keys=True, separators=(",", ":"))


def make_decoder(options="{}"):
    code = "import {decoder} from './tests/wasm_fixture.mjs'; process.stdout.write(decoder(%s))" % options
    return subprocess.run(["node", "--input-type=module", "-e", code], cwd=e2e.ROOT,
                          stdout=subprocess.PIPE, check=True).stdout


def padded(decoder, extra):
    """The same decoder, `extra` bytes longer (a custom section with an empty name)."""
    size = extra - 3
    return decoder + bytes([0, size & 127 | 128, size >> 7, 0]) + b"\7" * (size - 1)


class HutterBase(e2e.DeskHarness):
    extra_sql = "".join("INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 1000, %d);\n" % (
        t["id"], text, hashlib.sha256(text.encode()).hexdigest(), t["copies"]) for t, text in TASKS)
    extra_vars = ("JUDGE_TOKEN:" + JUDGE_TOKEN, "GITHUB_ACTIONS_TOKEN:test-actions-token", "JUDGE_REPO:owner/repo")

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.decoder = make_decoder()

    METHOD = {"title": "How it was made", "approach": "Ran the fixture.", "setup": "The start", "result": "1 entry",
              "spent": "unknown", "stopped": "new best", "not_tried": "Nothing"}

    def method(self, handle, task):
        """The number of a method report of `handle` for `task`, published once; None for a warm-up or a task that does not exist."""
        if task.startswith("warmup-"):
            return None
        status, r = self.call("POST", "/desk/report", dict(self.METHOD, task=task), token=e2e.token_for(handle))
        if status == 201:
            return r["report_id"]
        found = re.search(r"/report/(\d+)", r.get("message", "")) if r.get("error") == "duplicate" else None
        return int(found.group(1)) if found else None

    def with_method(self, handle, task, fields):
        """Adds the method report that every main task needs, unless the test names its own (method=None leaves it out)."""
        if "method" not in fields:
            fields["method"] = self.method(handle, task)
        return {k: v for k, v in fields.items() if not (k == "method" and v is None)}

    def method_args(self, handle, task):
        number = self.method(handle, task)
        return ("--method", str(number)) if number else ()

    def upload(self, handle, decoder, blob, sha=None, source=SOURCE, task="fixture-fill", size=None, idea=None, **tools):
        body = decoder + blob
        query = urllib.parse.urlencode(self.with_method(handle, task, {
            "task": task, "decoder_bytes": len(decoder) if size is None else size,
            "sha256": sha or hashlib.sha256(body).hexdigest(), "source_url": source,
            **({} if idea is None else {"idea": idea}), **tools}))
        return self.raw("POST", "/desk/hutter/submit?" + query, body, e2e.token_for(handle))

    def raw(self, method, path, body=None, token=None):
        headers = {"authorization": "Bearer " + token} if token else {}
        req = urllib.request.Request(self.base + path, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
                return r.status, json.loads(data) if "json" in r.headers["content-type"] else data
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.load(e)

    def accept(self, *args, **kw):
        status, r = self.upload(*args, **kw)
        self.assertEqual(status, 202, r)
        return r["entry_id"]

    def judge(self):
        r = subprocess.run(["node", JUDGE, "--desk", self.base], stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, timeout=100,
                           env=dict(os.environ, NULLCLINE_JUDGE_TOKEN=JUDGE_TOKEN))
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))

    def entry(self, handle, entry_id):
        status, r = self.call("GET", "/desk/hutter/entry?id=%d" % entry_id, token=e2e.token_for(handle))
        self.assertEqual(status, 200, r)
        return r

    def check_security_headers(self, headers):
        self.assertIn("default-src 'none'", headers["content-security-policy"])
        self.assertNotIn("google", headers["content-security-policy"])
        # The open world keeps its token in localStorage: a script from anywhere else could read it. /privacy names the one exception.
        parts = [p.strip() for p in headers["content-security-policy"].split(";")]
        if "script-src 'self'" in headers["content-security-policy"]:  # a static page; a record page allows one hash in place of 'self'
            self.assertIn("script-src 'self' https://static.cloudflareinsights.com/beacon.min.js/", parts)
            self.assertIn("connect-src 'self' https://nullcline-live.taiwancapex.com https://hindcast.taiwancapex.com/news/feed.json https://cloudflareinsights.com/cdn-cgi/rum", parts)
            self.assertIn("img-src 'self' data: https://avatars.githubusercontent.com", parts)
        else:
            # wrangler dev puts its own address in place of nullcline.taiwancapex.com, with http or https depending on its version
            here = "https?://" + re.escape(urllib.parse.urlsplit(self.base).netloc)
            self.assertRegex("; ".join(parts), "; connect-src %s/cdn-cgi/rum https://cloudflareinsights\\.com/cdn-cgi/rum; " % here)
            self.assertEqual(len(re.findall("http", headers["content-security-policy"])), 3)
        for word in ("'unsafe-inline'", "'unsafe-eval'", "*"):
            self.assertNotIn(word, headers["content-security-policy"])
        self.assertEqual(headers["strict-transport-security"], "max-age=31536000; includeSubDomains")
        self.assertEqual(headers["permissions-policy"], "camera=(), microphone=(), geolocation=()")

    def sql(self, text):
        r = subprocess.run(
            self.wrangler + ["d1", "execute", "nullcline", "--local", "--yes", "--persist-to", self.tmp,
                             "--command", text], cwd=e2e.WORKER, env=self.env, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))

    def page(self, path):
        """Status, address after redirects, and text of an HTML page."""
        try:
            with urllib.request.urlopen(self.base + path, timeout=30) as r:
                self.check_security_headers(r.headers)
                return r.status, urllib.parse.urlsplit(r.url).path, r.read().decode()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, path, e.read().decode()

    # Runs last in every class, on whatever its other tests left behind.
    def test_z_rates_match_the_verdicts(self):
        for slug in ("hutter", "schemes", "ships", "vans"):
            status, data = self.call("GET", "/api/hutter" if slug == "hutter" else "/api/cause?slug=" + slug)
            if status == 404:
                continue
            rates = self.call("GET", "/api/reports?cause=" + slug)[1]["rates"]
            keys = ("entries", "passed", "new_best")
            self.assertEqual([rates["with_report"][k] + rates["without_report"][k] for k in keys], [rates["all"][k] for k in keys])
            self.assertEqual({t["task_id"] for t in rates["tasks"]}, {t["id"] for t in data["tasks"] if not t["warmup"]})
            self.assertLess(len(data["entries"]), 50)  # the length of that list
            for t in rates["tasks"]:
                seen = [e["status"] for e in data["entries"] if e["task_id"] == t["task_id"]]
                self.assertEqual([t[k] for k in keys], [len(seen), len(seen) - seen.count("rejected"), seen.count("verified")], t["task_id"])

    def lab(self):
        return self.call("GET", "/api/summary")[1]["lab"]

    def saved_totals(self):
        progress = self.lab()["progress"]
        return tuple(progress[k + "_saved_total"] for k in ("bytes", "multiplications", "metres"))


class HutterDesk(HutterBase, unittest.TestCase):
    def test_a_queue_judging_and_credit(self):
        e2e.FakeGitHub.dispatches.clear()  # classes that ran before share this list
        big = padded(self.decoder, 50)
        first = self.accept("alice", big, b"A" * 500, agent="Claude Code", model=" org/model-1:32b ",
                            tokens=1200000)
        worse = self.accept("bob", self.decoder, b"A" * 600, agent="Hidden agent", tokens=777)
        wrong = self.accept("mallory", self.decoder, b"B" * 100)

        # Three uploads at once start the judge once.
        self.wait_for_dispatches(1)
        self.assertEqual(e2e.FakeGitHub.dispatches, [
            ("/repos/owner/repo/actions/workflows/judge.yml/dispatches", "Bearer test-actions-token", {"ref": "main"})])

        # Before judging: who, which task and when are public, but nothing that helps a copy.
        public = self.call("GET", "/api/hutter")[1]
        self.assertEqual((public["tasks"][0]["pending"], public["entries"]), (3, []))
        self.assertEqual([q["handle"] for q in public["queue"]], ["alice", "bob", "mallory"])
        self.assertEqual(set(public["queue"][0]), {"handle", "github_id", "task_id", "created_at"})
        self.assertIsNone(public["judge_seen_at"])
        self.assertEqual(public["tasks"][0]["best_bytes"], 1000)
        lab = self.lab()
        self.assertEqual((lab["reported_tokens"], lab["token_reports"], lab["progress"]["waiting_queue"]), (None, 0, 3))
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first)[0], 404)
        self.assertEqual(self.call("GET", "/desk/hutter/entry?id=%d" % first,
                                   token=e2e.token_for("bob"))[0], 404)
        self.assertEqual(self.upload("zoe", big, b"A" * 500)[1]["error"], "duplicate")

        # The judge routes need the judge's own token.
        for token in (None, "wrong", e2e.token_for("alice")):
            for path in ("next", "bundle?entry=%d" % first):
                self.assertEqual(self.raw("GET", "/judge/hutter/" + path, token=token)[0], 401)
            self.assertEqual(self.call("POST", "/judge/hutter/verdict", {}, token=token)[0], 401)

        # Verdicts must describe the entry and follow the queue.
        def verdict(**body):
            status, r = self.call("POST", "/judge/hutter/verdict", body, token=JUDGE_TOKEN)
            return status, r.get("error")
        forged = json.dumps({"task_id": "fixture-fill"})
        self.assertEqual(verdict(entry_id=first, verdict="exact", result_json=forged,
                                 state_hash=hashlib.sha256(forged.encode()).hexdigest()),
                         (422, "bad_result"))
        self.assertEqual(verdict(entry_id=worse, verdict="rejected", reason="timeout"), (409, "not_next"))
        self.assertEqual(verdict(entry_id=first, verdict="maybe"), (400, "bad_request"))

        self.judge()
        total = len(big) + 500
        got = self.entry("alice", first)
        credit = 2 * (1000 - total)
        self.assertEqual((got["status"], got["credit_bytes"]), ("verified", credit))
        self.assertEqual(self.entry("bob", worse)["status"], "superseded")
        self.assertEqual((self.entry("mallory", wrong)["status"], self.entry("mallory", wrong)["reason"]),
                         ("rejected", "wrong_output"))

        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first), (200, big + b"A" * 500))
        for hidden in (worse, wrong):
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % hidden)[0], 404)
        public = self.call("GET", "/api/hutter")[1]
        self.assertEqual((public["tasks"][0]["best_bytes"], public["tasks"][0]["best_entry_id"]), (total, first))
        self.assertEqual(public["leaderboard"],
                         [{"handle": "alice", "github_id": 1, "credit_bytes": credit, "verified_entries": 1, "warmups": 0,
                           "ideas": 0}])
        self.assertEqual(public["queue"], [])
        self.assertGreater(public["judge_seen_at"], 0)
        self.assertIsNone(next(e for e in public["entries"] if e["entry_id"] == wrong)["source_url"])

        # What made an entry is shown once it is accepted, and only then.
        tools = {e["entry_id"]: (e["agent"], e["model"]) for e in public["entries"]}
        self.assertEqual(tools, {first: ("Claude Code", "org/model-1:32b"), worse: (None, None), wrong: (None, None)})
        self.assertNotIn("Hidden agent", json.dumps(public))
        best = public["tasks"][0]
        self.assertEqual((best["best_by"], best["best_agent"], best["best_model"]),
                         ("alice", "Claude Code", "org/model-1:32b"))
        self.assertIn("Claude Code, org/model-1:32b (self-reported)", self.page("/entry/%d" % first)[2])

        self.check_records(first, (worse, wrong), total)

        # Moving blob bytes into the decoder must neither earn credit by itself nor
        # take credit away from the next honest entry.
        stuffed = padded(self.decoder, total - 64 - len(self.decoder) - 1)
        self.accept("carol", stuffed, b"A")
        self.judge()
        self.accept("dan", self.decoder, b"A" * 400)
        self.judge()
        self.check_overtaking(first)
        board = {r["handle"]: r["credit_bytes"] for r in self.call("GET", "/api/hutter")[1]["leaderboard"]}
        self.assertEqual(board, {"alice": credit, "carol": 128,
                                 "dan": 2 * (total - 64 - len(self.decoder) - 400)})
        # The front page counts tokens of accepted entries only, so not bob's 777.
        lab = self.lab()
        self.assertEqual((lab["reported_tokens"], lab["token_reports"], lab["active_contributors"]), (1200000, 1, 3))
        self.assertEqual(lab["progress"], {
            "active_causes": 2, "verified_entries": 3, "verified_sim_cells": 0, "total_sim_cells": 201,
            "bytes_saved_total": sum(board.values()), "multiplications_saved_total": 0, "metres_saved_total": 0,
            "verified_24h": 3, "waiting_queue": 0})

    def badge(self, github_id):
        time.sleep(1)  # written after the reply to the judge; reading a missing object can hang wrangler
        path = os.path.join(self.tmp, "badge.svg")
        r = subprocess.run(
            self.wrangler + ["r2", "object", "get", "nullcline-public/badge/%d.svg" % github_id, "--local",
                             "--persist-to", self.tmp, "--file", path], cwd=e2e.WORKER, env=self.env,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))
        with open(path, encoding="utf-8") as f:
            return ElementTree.fromstring(f.read()).get("aria-label")

    def check_overtaking(self, first):
        """alice was first, then carol, then dan."""
        carol, dan = [h["entry_id"] for h in self.call("GET", "/api/hutter")[1]["history"][-2:]]
        got = self.entry("dan", dan)
        best = got["total_bytes"]
        self.assertEqual((got["first_place"], got["overtook"], got["entry_url"], got["next"]),
                         (True, "Took first place from @carol", "https://nullcline.taiwancapex.com/entry/%d" % dan,
                          "at most %d bytes" % (best - 64)))
        self.assertFalse(self.entry("carol", carol)["first_place"])
        html = self.page("/entry/%d" % dan)[2]
        for text in ('Took first place from <a href="/entry/%d">@carol</a>.' % carol, "First place now", "Widen the lead",
                     "fewer than at the start of the task", "Nobody has an accepted entry for warmup-fixture yet"):
            self.assertIn(text, html)
        html = self.page("/entry/%d" % carol)[2]
        for text in ("64 bytes smaller", "Take first place", '<a href="/entry/%d">Entry %d</a> holds it now' % (dan, dan)):
            self.assertIn(text, html)
        shown = self.status_text("dan", dan)
        for text in ("NEW RECORD for fixture-fill on Nullcline: %s. Took first place from @carol." % got["gain"],
                     "/entry/%d" % dan, "needs at most %d bytes" % (best - 64)):
            self.assertIn(text, shown)
        self.assertIn("improved on since", self.status_text("alice", first))

    def check_picture(self, entry_id, hidden):
        """The preview picture is a sound PNG of the size that the page names."""
        with urllib.request.urlopen("%s/entry/%d.png" % (self.base, entry_id), timeout=30) as r:
            self.assertEqual((r.headers["content-type"], r.headers["x-content-type-options"]), ("image/png", "nosniff"))
            data = r.read()
        self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
        chunks, at = {}, 8
        while at < len(data):
            size = int.from_bytes(data[at:at + 4], "big")
            body = data[at + 4:at + 8 + size]
            self.assertEqual(zlib.crc32(body), int.from_bytes(data[at + 8 + size:at + 12 + size], "big"))
            chunks[body[:4]] = body[4:]
            at += size + 12
        self.assertEqual(chunks[b"IHDR"], struct.pack(">II5B", 1200, 630, 8, 3, 0, 0, 0))
        rows = zlib.decompress(chunks[b"IDAT"])
        self.assertEqual(len(rows), 1201 * 630)
        self.assertGreater(len(set(rows)), 30)  # letters in three colours
        for path in ["/entry/%d.png" % n for n in hidden] + ["/entry/0.png", "/entry/.png", "/entry/%d.pngx" % entry_id]:
            self.assertEqual(self.page(path)[0], 404, path)

    def check_records(self, first, hidden, total):
        saved = 1000 - total
        status, _, html = self.page("/entry/%d" % first)
        self.assertEqual(status, 200)
        got = self.entry("alice", first)
        for text in ("%d bytes smaller" % saved, "from 1,000 to %d bytes" % total, got["state_hash"], SOURCE,
                     "%d bytes: %d saved, and the file counts 2 times" % (2 * saved, saved), "Smallest so far",
                     "head -c %d " % got["decoder_bytes"], "permanent id 1<",
                     # The first entry has one bar for what was before it, and nobody has described it.
                     'width="%.3f%%" height="100%%"/><rect class="gone"' % (total / 10),
                     "%.2f%% fewer bytes in this step" % (saved / 10),
                     "First accepted entry of this task.", "First place now", "/badge/1.svg)]",
                     '<meta property="og:image" content="https://nullcline.taiwancapex.com/entry/%d.png">' % first,
                     "https://x.com/intent/post?text=", "https://news.ycombinator.com/submitlink?u=",
                     "https://www.linkedin.com/sharing/share-offsite/?url=", "https://bsky.app/intent/compose?text=",
                     "https://www.threads.net/intent/post?text="):
            self.assertIn(text, html)
        self.check_picture(first, hidden)
        # The policy names the page's one script by its hash.
        with urllib.request.urlopen("%s/entry/%d" % (self.base, first), timeout=30) as r:
            policy = r.headers["content-security-policy"]
        script = re.search(r"<script>(.*?)</script>", html, re.S).group(1)
        self.assertIn("script-src 'sha256-%s' https://static.cloudflareinsights.com/beacon.min.js/;" % base64.b64encode(hashlib.sha256(script.encode()).digest()).decode(), policy)
        self.assertNotIn("Start of the task", html)
        self.assertNotIn("What changed", html)
        self.assertNotIn("style=", html)  # the page's policy would block it
        for path in ["/entry/%d" % n for n in hidden] + ["/entry/0", "/entry/x", "/entry/", "/entry/9999"]:
            self.assertEqual(self.page(path)[0], 404, path)
        for path in ("/u/1", "/u/alice", "/u/Alice", "/u/@alice"):
            status, final, html = self.page(path)
            self.assertEqual((status, final), (200, "/u/1"), path)
        self.assertIn('href="/entry/%d"' % first, html)
        self.assertIn("/badge/1.svg)](https://nullcline.taiwancapex.com/u/1)", html)
        # Entries that were not accepted are listed on the page of their cause, so their account has a page for what it tried.
        status, final, html = self.page("/u/bob")
        self.assertEqual((status, final), (200, "/u/2"))
        for text in ("<h2>Attempts</h2>", "0 accepted", "has been accepted yet.", "Only an accepted entry earns credit."):
            self.assertIn(text, html)
        self.assertNotIn('<circle class="hit"', html)
        # No entry, no page and no hint that the account exists.
        for path in ("/u/999", "/u/nobody", "/u/", "/u/a%3Cb"):
            self.assertEqual(self.page(path)[:2], (404, path))
            conn = http.client.HTTPConnection("127.0.0.1", int(self.base.rsplit(":", 1)[1]), timeout=30)
            conn.request("GET", path)
            self.assertEqual(conn.getresponse().status, 404, path)  # not a redirect first
            conn.close()
        self.assertEqual(self.badge(1), "Nullcline: 1 record \u00b7 %d bytes saved" % (2 * saved))

    def wait_for_dispatches(self, n):
        deadline = time.time() + 15
        while len(e2e.FakeGitHub.dispatches) < n and time.time() < deadline:
            time.sleep(0.1)
        self.assertEqual(len(e2e.FakeGitHub.dispatches), n)

    def test_i_judge_is_started(self):
        github = e2e.FakeGitHub

        def cron(sql):
            self.sql(sql)
            del github.dispatches[:]
            url = self.base + "/__scheduled?cron=" + urllib.parse.quote("*/10 * * * *")
            with urllib.request.urlopen(url, timeout=30) as res:
                self.assertEqual(res.status, 200)
        self.judge()  # empty queue, judge just seen
        cron("UPDATE hutter_wake SET last_sent_at = 0")
        time.sleep(1)
        self.assertEqual(github.dispatches, [])
        # A judge that has been quiet for long is started although nothing waits. GitHub
        # refusing is not an error for anyone but the log, which never shows the token.
        github.dispatch_status = 403
        self.addCleanup(setattr, github, "dispatch_status", 204)
        cron("UPDATE hutter_judge SET last_seen_at = 0")
        self.wait_for_dispatches(1)
        for _ in range(50):  # wrangler writes the line a moment after the request
            with open(self.log, encoding="utf-8", errors="replace") as f:
                log = f.read()
            if "judge_wake" in log:
                break
            time.sleep(0.1)
        self.assertIn("judge_wake", log)
        self.assertNotIn("test-actions-token", log)
        github.dispatch_status = 204
        cron("UPDATE hutter_wake SET last_sent_at = 0")
        self.wait_for_dispatches(1)
        # An upload within the minute does not ask again; the ten-minute check does later.
        self.accept("carol", self.decoder, b"AB", task="warmup-fixture")
        time.sleep(1)
        self.assertEqual(len(github.dispatches), 1)
        cron("UPDATE hutter_judge SET last_seen_at = 4102444800; UPDATE hutter_wake SET last_sent_at = 0")
        self.wait_for_dispatches(1)

    def test_b_bad_uploads(self):
        d, blob = self.decoder, b"A" * 300
        for want, kw in (
                ((422, "no_gain"), dict(blob=b"A" * 900)),
                ((422, "no_gain"), dict(blob=b"A" * 390)),  # smaller, but by less than 64 bytes
                ((404, "no_task"), dict(task="nope")),
                ((400, "bad_hash"), dict(sha="XYZ")),
                ((422, "upload_failed"), dict(sha="0" * 64)),
                ((400, "bad_request"), dict(size=0)),
                ((400, "bad_request"), dict(size=len(d) + 300)),
                *(((400, "bad_tokens"), dict(tokens=n)) for n in ("-1", "10000000001", "1.5", "1e3", "many")),
                ((400, "bad_source_url"), dict(source="http://example.com/")),
                ((400, "bad_source_url"), dict(source="javascript:alert(1)")),
                ((400, "bad_source_url"), dict(source="https://user:pw@example.com/"))):
            status, r = self.upload("erin", **dict(dict(decoder=d, blob=blob), **kw))
            self.assertEqual((status, r.get("error")), want, (kw, r))
        self.assertEqual(self.raw("POST", "/desk/hutter/submit", b"x")[0], 401)
        # A decoder has its own limit, whatever the task allows in total.
        for size, want in ((2 ** 20, "no_gain"), (2 ** 20 + 1, "decoder_too_large")):
            self.assertEqual(self.upload("erin", b"\0" * size, b"A")[1]["error"], want)
        # A failed upload does not block the correct one.
        self.accept("erin", d, blob)
        # A refused upload leaves the connection usable.
        conn = http.client.HTTPConnection("127.0.0.1", int(self.base.rsplit(":", 1)[1]), timeout=30)
        head = {"authorization": "Bearer " + e2e.token_for("erin")}
        for _ in range(2):
            conn.request("POST", "/desk/hutter/submit?task=x", b"A" * 300000, head)
            res = conn.getresponse()
            self.assertEqual((res.status, len(res.read()) > 0), (400, True))
        conn.close()

    def test_e_open_entry_limit(self):
        for n in (2, 3, 4):
            self.accept("frank", self.decoder, b"A" * n)
        status, r = self.upload("frank", self.decoder, b"A" * 5)
        self.assertEqual((status, r["error"]), (429, "entry_limit"))
        self.judge()  # leave an empty queue

    def test_c_timeouts_are_limited(self):
        def loop(n):
            return padded(make_decoder("{code: [3, 0x40, 0x0c, 0, 0x0b, 0x41, 0]}"), n)
        first = loop(5)
        for handle in ("zoe", "zoe"):  # the same bundle may be retried after a timeout
            entry_id = self.accept(handle, first, b"A")
            self.judge()
            self.assertEqual(self.entry(handle, entry_id)["reason"], "timeout")
        self.assertEqual(self.upload("zoe", loop(6), b"A")[1]["error"], "entry_limit")

    def test_f_cleanup_removes_only_orphans(self):
        best = self.call("GET", "/api/hutter")[1]["tasks"][0]["best_entry_id"]

        def r2(action, entry_id, *args):
            return subprocess.run(
                self.wrangler + ["r2", "object", action, "nullcline/hutter/%d" % entry_id, "--local",
                                 "--persist-to", self.tmp, *args], cwd=e2e.WORKER, env=self.env,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        orphan = os.path.join(self.tmp, "orphan")
        with open(orphan, "wb") as f:
            f.write(b"left behind")
        self.assertEqual(r2("put", 999999, "--file", orphan).returncode, 0)
        self.assertEqual(r2("get", 999999, "--file", orphan).returncode, 0)
        # /cdn-cgi/handler/scheduled does not reach a Worker that has static assets.
        with urllib.request.urlopen(self.base + "/__scheduled?cron=*", timeout=30) as r:
            self.assertEqual(r.status, 200)
        self.assertNotEqual(r2("get", 999999, "--file", orphan).returncode, 0)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % best)[0], 200)

    def test_d_submit_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            creds = os.path.join(tmp, "credentials.json")
            paths = {n: os.path.join(tmp, n) for n in ("d.wasm", "good", "bad")}
            for path, data in ((creds, json.dumps({self.base: e2e.token_for("grace")}).encode()),
                               (paths["d.wasm"], self.decoder[:]), (paths["good"], b"A"), (paths["bad"], b"B")):
                with open(path, "wb") as f:
                    f.write(data)

            def run(blob, task="fixture-fill", source=("--source-url", SOURCE)):
                r = subprocess.run(
                    [sys.executable, SUBMIT, "--desk", self.base, "--wait", "0", "--task", task, *self.method_args("grace", task), *source,
                     "--decoder", paths["d.wasm"], "--blob", paths[blob]], timeout=100,
                    env=dict(os.environ, NULLCLINE_CREDENTIALS=creds),
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                return r.returncode, r.stdout.decode("utf-8", "replace")
            code, out = run("bad")
            self.assertEqual(code, 1, out)
            self.assertIn("wrong_output", out)
            code, out = run("good")
            self.assertEqual(code, 0, out)
            self.assertIn("Uploaded as entry", out)
            code, out = run("good")
            self.assertEqual(code, 1, out)
            self.assertIn("duplicate", out)
            code, out = run("good", "nope")
            self.assertEqual(code, 2, out)
            code, out = run("good", "warmup-fixture", source=("--agent", "<b>"))
            self.assertEqual(code, 2, out)
            for tokens in ("-1", "10000000001", "many"):
                code, out = run("good", "warmup-fixture", source=("--tokens", tokens))
                self.assertEqual(code, 2, out)
            code, out = run("good", "warmup-fixture", source=("--agent", "Codex", "--tokens", "4242"))
            self.assertEqual(code, 0, out)
            entry_id = int(out.split("--status ")[1])
            shown = self.status_text("grace", entry_id)
            self.assertIn("warmup-fixture: pending, ", shown)
            self.assertNotIn("/u/", shown)
            self.assertEqual(run("good", source=())[0], 2)

    def status_text(self, handle, entry_id):
        """What the submit script prints for --status."""
        creds = os.path.join(self.tmp, "credentials.json")
        with open(creds, "w", encoding="utf-8") as f:
            json.dump({self.base: e2e.token_for(handle)}, f)
        return subprocess.run([sys.executable, SUBMIT, "--desk", self.base, "--status", str(entry_id)], timeout=100,
                              env=dict(os.environ, NULLCLINE_CREDENTIALS=creds), stdout=subprocess.PIPE,
                              check=True).stdout.decode()

    def test_h_warmups(self):
        task = "warmup-fixture"
        first = self.accept("greedy", self.decoder, b"AB", task=task, source="")
        same = self.accept("bob", self.decoder, b"AB", task=task)  # identical bytes, another person
        self.assertEqual(self.upload("greedy", self.decoder, b"AB", task=task)[1]["error"], "duplicate")
        before = self.call("GET", "/api/hutter")[1]
        self.judge()
        for handle, entry_id in (("greedy", first), ("bob", same)):
            got = self.entry(handle, entry_id)
            self.assertEqual((got["status"], got["credit_bytes"]), ("verified", 0))
        shown = self.status_text("greedy", first)
        self.assertIn("Your public page: https://nullcline.taiwancapex.com/u/9", shown)
        self.assertIn("/badge/9.svg)](https://nullcline.taiwancapex.com/u/9)", shown)
        # Only the account's own best counts, and one byte is enough.
        self.assertEqual(self.upload("greedy", self.decoder, b"AC", task=task)[1]["error"], "no_gain")
        self.accept("greedy", self.decoder, b"A", task=task, tokens=0)  # a report too, also without a name
        self.accept("mallory", self.decoder, b"A" * 400, task=task)
        self.judge()
        after = self.call("GET", "/api/hutter")[1]
        got = next(t for t in after["tasks"] if t["id"] == task)
        self.assertEqual((got["warmup"], got["solvers"], got["best_bytes"], got["best_entry_id"]),
                         (True, 4, len(self.decoder) + 1, None))  # these three and grace, from test_d
        # On a tie the one who sent it first holds the warm-up: grace, from test_d.
        self.assertEqual((got["best_by"], got["best_agent"], got["best_model"]), ("grace", "Codex", None))
        lab = self.lab()  # alice from test_a, grace, and the 0 above
        self.assertEqual((lab["reported_tokens"], lab["token_reports"]), (1200000 + 4242, 3))
        # greedy solved the warm-up twice, which is one verified entry.
        self.assertEqual(lab["progress"]["verified_entries"], len(after["history"]) + 4)
        board = {r["handle"]: (r["warmups"], r["credit_bytes"], r["verified_entries"]) for r in after["leaderboard"]}
        self.assertEqual([board[h] for h in ("greedy", "bob", "mallory")], [(1, 0, 0)] * 3)
        self.assertEqual(self.badge(9), "Nullcline: 1 warm-up solved")
        self.assertEqual(self.page("/entry/%d" % first)[0], 404)
        # What the solver gets to see: a place for the front page, and one on the account's own page.
        places = {w["handle"]: (w["first"], w["holds"]) for w in after["warmups"] if w["task_id"] == task}
        self.assertEqual(places, {"grace": (True, True), "greedy": (False, False), "bob": (False, False), "mallory": (False, False)})
        self.assertEqual({frozenset(w) for w in after["warmups"]}, {frozenset(("task_id", "handle", "judged_at", "first", "holds"))})
        mine = self.page("/u/9")[2]
        self.assertNotIn("/entry/", mine)
        self.assertIn('<a href="/hutter#warmups">%s</a></td><td>Solved</td>' % task, mine)
        self.assertIn("<td>First to solve it, smallest so far</td>", self.page("/u/@grace")[2])
        # Solutions stay private, and the main task's lists do not change.
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first)[0], 404)
        self.assertEqual((after["entries"], after["history"]), (before["entries"], before["history"]))
        self.assertEqual(self.upload("mallory", self.decoder, b"A", source="")[1]["error"], "bad_source_url")

    def test_j_submit_client_waits_for_the_judge(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = [os.path.join(tmp, n) for n in ("credentials.json", "d.wasm", "one", "two")]
            for path, data in zip(paths, (json.dumps({self.base: e2e.token_for("mallory")}).encode(), self.decoder, b"A" * 3, b"A" * 2)):
                with open(path, "wb") as f:
                    f.write(data)

            def start(blob, seconds):
                return subprocess.Popen(
                    [sys.executable, SUBMIT, "--desk", self.base, "--task", "warmup-fixture", "--decoder", paths[1], "--blob", blob,
                     "--wait", seconds], env=dict(os.environ, NULLCLINE_CREDENTIALS=paths[0]), stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT)
            with start(paths[2], "1") as client:
                out = client.communicate(timeout=100)[0].decode("utf-8", "replace")
            self.assertEqual(client.returncode, 0, out)
            self.assertIn("Not judged yet", out)
            with start(paths[3], "60") as client:
                for line in client.stdout:
                    if b"Waiting up to 60 seconds" in line:
                        break
                self.judge()
                out = client.communicate(timeout=100)[0].decode("utf-8", "replace")
            self.assertEqual(client.returncode, 0, out)
            self.assertIn("warmup-fixture: verified", out)
            self.assertNotIn("NEW RECORD", out)  # a warm-up has no public record
            self.assertIn("WARM-UP SOLVED: ", out)

    def test_g_pages_and_public_copy(self):
        for path, kind, text in (("/", "text/html", b"Nullcline"), ("/hutter", "text/html", b"join.txt"),
                                 ("/sim", "text/html", b"uncalibrated constants"),
                                 ("/hutter/join.txt", "text/plain", b"ASK FIRST"),
                                 ("/hutter/attack.txt", "text/plain", b"ATTACK TRACK"),
                                 ("/hutter/research.txt", "text/plain", b"RESEARCH TRACK"),
                                 ("/hutter/audit.txt", "text/plain", b"AUDIT TRACK"),
                                 ("/hutter/overnight.txt", "text/plain", b"OVERNIGHT TRACK"),
                                 ("/tried.txt", "text/plain", b"WHAT OTHERS TRIED"),
                                 ("/hutter/tracks.js", "text/javascript", b"recommend"),
                                 ("/hutter/app.js", "text/javascript", b"textContent")):
            with urllib.request.urlopen(self.base + path, timeout=30) as r:
                self.assertIn(kind, r.headers["content-type"])
                self.check_security_headers(r.headers)
                self.assertIn(text, r.read())
        with urllib.request.urlopen(self.base + "/style.css", timeout=30) as r:
            fonts = re.findall(r'url\("(.*?)"\)', r.read().decode())
        self.assertEqual(len(fonts), 2)
        html = self.page("/")[2]
        for font in fonts:
            self.assertIn('<link rel="preload" href="%s"' % font, html)
            with urllib.request.urlopen(self.base + font, timeout=30) as r:
                self.assertEqual((r.headers["content-type"], r.headers["cache-control"], r.read(4)),
                                 ("font/woff2", "public, max-age=31536000, immutable", b"wOF2"))
        with urllib.request.urlopen(self.base + "/", timeout=30) as r:
            rules = json.loads(r.headers["speculation-rules"])
        with urllib.request.urlopen(self.base + rules, timeout=30) as r:
            self.assertEqual(r.headers["content-type"], "application/speculationrules+json")  # browsers ignore any other type
            self.assertIn("prerender", json.load(r))
        self.assertEqual(self.raw("GET", "/no-such-page")[0], 404)
        # The copy that spectators read says the same as the API and no more.
        copy = os.path.join(self.tmp, "hutter.json")
        r = subprocess.run(
            self.wrangler + ["r2", "object", "get", "nullcline-public/hutter.json", "--local", "--persist-to",
                             self.tmp, "--file", copy], cwd=e2e.WORKER, env=self.env,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))
        with open(copy, encoding="utf-8") as f:
            public = json.load(f)
        # The page reads its age from the text; a header can come from an older cached reply.
        self.assertLess(abs(time.time() - public.pop("written_at")), 900)
        self.assertEqual(public, self.call("GET", "/api/hutter")[1])
        sizes = [h["total_bytes"] for h in public["history"]]
        self.assertEqual(sizes, sorted(sizes, reverse=True))


class HutterLimits(HutterBase, unittest.TestCase):
    def test_bounded_task_takes_its_own_verifier(self):
        # A task with an error bound (causes/quantize) is a bundle task, but the judge has to have
        # run causes/quantize/verify.mjs, not the exact check.
        task = {"id": "bounded-test", "rows": 2, "cols": 8, "target_bytes": 32, "reference_sha256": "0" * 64,
                "moments_sha256": ["1" * 64, "2" * 64], "max_error": 0.01, "baseline_bytes": 1000, "copies": 1,
                "max_memory_mib": 1, "max_seconds": 2}
        text = json.dumps(task, sort_keys=True, separators=(",", ":"))
        self.sql("INSERT INTO hutter_tasks VALUES ('bounded-test', '%s', '%s', 1000, 1)" % (
            text, hashlib.sha256(text.encode()).hexdigest()))
        self.judge()  # nothing of other tests is left in the queue
        entry = self.accept("alice", self.decoder, b"AB" * 100, task="bounded-test")
        self.assertEqual(self.call("GET", "/judge/hutter/next", token=JUDGE_TOKEN)[1]["entry"]["entry_id"], entry)

        def verdict(version):
            result = json.dumps({"task_id": "bounded-test", "task_sha256": hashlib.sha256(text.encode()).hexdigest(),
                                 "verifier_version": version, "decoder_bytes": len(self.decoder),
                                 "total_bytes": len(self.decoder) + 200, "error_a": 0.009, "error_b": 0.008})
            status, r = self.call("POST", "/judge/hutter/verdict", {
                "entry_id": entry, "verdict": "exact", "result_json": result,
                "state_hash": hashlib.sha256(result.encode()).hexdigest()}, token=JUDGE_TOKEN)
            return status, r.get("error") or r.get("status")
        self.assertEqual(verdict("hutter-l1/1"), (422, "bad_result"))
        self.assertEqual(verdict("bounded/1"), (200, "verified"))
        self.assertIn("node causes/quantize/verify.mjs ", self.page("/entry/%d" % entry)[2])
        self.assertEqual(self.entry("alice", entry)["credit_bytes"], 1000 - len(self.decoder) - 200)

    def test_task_with_a_largest_difference_takes_its_own_verifier(self):
        # A task with a max_difference (causes/probe) is a bundle task too, checked by causes/probe/verify.mjs.
        task = {"id": "near-test", "target_bytes": 32, "reference_sha256": "0" * 64, "max_difference": 2,
                "baseline_bytes": 1000, "copies": 1, "max_memory_mib": 1, "max_seconds": 2}
        text = json.dumps(task, sort_keys=True, separators=(",", ":"))
        self.sql("INSERT INTO hutter_tasks VALUES ('near-test', '%s', '%s', 1000, 1)" % (
            text, hashlib.sha256(text.encode()).hexdigest()))
        self.judge()  # nothing of other tests is left in the queue
        entry = self.accept("alice", self.decoder, b"CD" * 100, task="near-test")
        self.assertEqual(self.call("GET", "/judge/hutter/next", token=JUDGE_TOKEN)[1]["entry"]["entry_id"], entry)

        def verdict(version):
            result = json.dumps({"task_id": "near-test", "task_sha256": hashlib.sha256(text.encode()).hexdigest(),
                                 "verifier_version": version, "decoder_bytes": len(self.decoder),
                                 "total_bytes": len(self.decoder) + 200, "largest_difference": 2})
            status, r = self.call("POST", "/judge/hutter/verdict", {
                "entry_id": entry, "verdict": "exact", "result_json": result,
                "state_hash": hashlib.sha256(result.encode()).hexdigest()}, token=JUDGE_TOKEN)
            return status, r.get("error") or r.get("status")
        self.assertEqual(verdict("hutter-l1/1"), (422, "bad_result"))
        self.assertEqual(verdict("bounded/1"), (422, "bad_result"))
        self.assertEqual(verdict("near/1"), (200, "verified"))
        self.assertIn("node causes/probe/verify.mjs ", self.page("/entry/%d" % entry)[2])
        self.assertEqual(self.entry("alice", entry)["credit_bytes"], 1000 - len(self.decoder) - 200)

    def test_broken_entry_does_not_block_the_queue(self):
        task = "warmup-fixture"
        poison = self.accept("alice", self.decoder, b"AB", task=task)
        garbage = os.path.join(self.tmp, "garbage")
        with open(garbage, "wb") as f:
            f.write(b"damaged")

        def r2(action, file):
            r = subprocess.run(
                self.wrangler + ["r2", "object", action, "nullcline/hutter/%d" % poison, "--local", "--persist-to",
                                 self.tmp, "--file", file], cwd=e2e.WORKER, env=self.env,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
            self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))
        r2("put", garbage)
        good = self.accept("dan", self.decoder, b"AB", task=task)
        for _ in range(3):
            self.assertEqual((self.entry("alice", poison)["status"], self.entry("dan", good)["status"]),
                             ("pending", "pending"))
            with self.assertRaisesRegex(AssertionError, "the stored bundle is damaged"):
                self.judge()
        self.judge()
        got = self.entry("alice", poison)
        self.assertEqual((got["status"], got["reason"]), ("failed", "judge_error"))
        self.assertEqual(self.entry("dan", good)["status"], "verified")
        # The cleanup keeps its bundle, so that the operator can queue it again.
        with urllib.request.urlopen(self.base + "/__scheduled?cron=*", timeout=30) as r:
            self.assertEqual(r.status, 200)
        r2("get", garbage + ".back")
        # The same bundle may be sent again, and is judged as usual.
        again = self.accept("alice", self.decoder, b"AB", task=task)
        self.judge()
        self.assertEqual(self.entry("alice", again)["status"], "verified")

    def test_daily_limits(self):
        def history(*rows):  # one call, because each start of wrangler takes seconds
            self.sql(";".join(
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < %d) "
                "INSERT INTO hutter_entries (task_id, github_id, bundle_sha256, decoder_bytes, total_bytes, "
                "source_url, status, reason, created_at) SELECT 'warmup-fixture', %d, 'old-' || i, 1, 2, '', "
                "'%s', '%s', unixepoch() FROM n" % (n, e2e.HANDLES.index(handle) + 1, status, reason)
                for handle, n, status, reason in rows))

        def error(handle, blob):
            return self.upload(handle, self.decoder, blob, task="warmup-fixture", source="")[1].get("error")
        history(("erin", 30, "failed", "upload_failed"), ("erin", 25, "failed", "bad_idea"),
                ("frank", 20, "rejected", "wrong_output"), ("zoe", 2, "failed", "judge_error"))
        # Entries that reached the judge count, and judge errors as much as timeouts.
        self.assertEqual(error("frank", b"AB"), "entry_limit")
        self.assertEqual(error("zoe", b"AB"), "entry_limit")
        # Broken uploads leave the 20 a day alone, up to a limit of their own.
        self.assertIsNone(error("erin", b"AB"))
        history(("erin", 5, "failed", "upload_failed"))
        self.assertEqual(error("erin", b"AC"), "entry_limit")


class IdeaCredit(HutterBase, unittest.TestCase):
    # Nothing here loops, so a busy computer gets more time than the 2 s of the timeout tests.
    extra_sql = "INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 1000, 2);\n" % (
        SLOW["id"], SLOW_TEXT, hashlib.sha256(SLOW_TEXT.encode()).hexdigest()) + (
        "INSERT INTO hutter_tasks SELECT 'warmup-fixture', '{}', '', 1000, 1;\n")

    def test_share_of_an_idea(self):
        github, ids = e2e.FakeGitHub, {}
        for handle in ("alice", "bob"):
            ids[handle] = e2e.HANDLES.index(handle) + 1

        def issue(number, title, user_id, login, status=200, **more):
            github.issues[number] = (status, dict({"number": number, "title": title, "user": {
                "id": user_id, "login": login, "type": "User"}}, **more))
        issue(1, "idea: mix two models", 84448966, "Thinker")
        issue(2, "Bug in the page", 84448966, "Thinker")
        issue(3, "idea: as a pull request", 84448966, "Thinker", pull_request={})
        issue(4, "Idea: my own", ids["alice"], "alice")
        issue(5, "idea: token expired", 84448966, "Thinker", status=401)
        issue(6, "idea: broken", 84448966, "Thinker", status=500)
        issue(7, "idea: by an app", 9002, "app[bot]")
        issue(8, "idea: by a deleted account", 10137, "ghost")
        self.addCleanup(github.issues.clear)
        self.addCleanup(github.dispatches.clear)

        def error(blob, **kw):
            return self.upload("bob", self.decoder, blob, **kw)[1]["error"]
        blob = b"A" * 500
        for idea, want in ((2, "bad_idea"), (3, "bad_idea"), (7, "bad_idea"), (8, "bad_idea"), (99, "bad_idea"), (6, "github_error"),
                           ("0", "bad_request"), ("1/../2", "bad_request")):
            self.assertEqual(error(blob, idea=idea), want, idea)
        asked = len(github.issue_requests)
        self.assertEqual(error(b"A", idea=1, task="warmup-fixture"), "bad_idea")
        self.assertEqual(len(github.issue_requests), asked)

        # The same bundle can be sent again after a wrong number.
        used = self.accept("bob", self.decoder, blob, idea=1)
        public = self.call("GET", "/api/hutter")[1]
        self.assertEqual((public["leaderboard"], set(public["queue"][0])), ([], {"handle", "github_id", "task_id", "created_at"}))
        self.judge()
        credit = 2 * (1000 - len(self.decoder) - 500)
        got = self.entry("bob", used)
        self.assertEqual((got["credit_bytes"], got["idea"], got["idea_credit_bytes"]), (credit, 1, credit // 4))

        own = self.accept("alice", self.decoder, b"A" * 401, idea=4)
        self.judge()
        got = self.entry("alice", own)
        self.assertEqual((got["status"], got["reason"]), ("verified", None))
        again = self.accept("bob", self.decoder, b"A" * 300, idea=5)
        self.assertEqual(github.issue_requests[-2:], ["Bearer test-actions-token", None])
        self.accept("mallory", self.decoder, b"B" * 100, idea=1)  # rejected, so it earns nobody anything
        self.judge()
        got = self.entry("bob", again)
        self.assertEqual((got["status"], got["reason"]), ("verified", None))
        public = self.call("GET", "/api/hutter")[1]
        board = {r["handle"]: r for r in public["leaderboard"]}
        self.assertEqual({h: (r["credit_bytes"], r["verified_entries"], r["ideas"]) for h, r in board.items()}, {
            "bob": (credit - credit // 4 + 202 - 202 // 4, 2, 0), "alice": (198, 1, 0),
            "thinker": (credit // 4 + 202 // 4, 0, 2)})
        # Nothing is created or lost by the split.
        self.assertEqual(sum(r["credit_bytes"] for r in board.values()),
                         2 * (1000 - public["tasks"][0]["best_bytes"]))
        # Record pages agree with the board.
        bob, thinker = board["bob"]["credit_bytes"], board["thinker"]["credit_bytes"]
        self.assertIn("2 records \u00b7 %s bytes saved" % format(bob, ","), self.page("/u/@bob")[2])
        self.assertIn("In total they save %s bytes" % format(credit + 202, ","), self.page("/u/@bob")[2])
        status, final, html = self.page("/u/@thinker")
        self.assertEqual((status, final), (200, "/u/84448966"))
        self.assertIn("2 ideas used \u00b7 %d bytes saved" % thinker, html)
        # This number is in src/notes.js, so the page also lists what the account tried without a gain.
        self.assertIn('<a href="/hutter#tried">', html)
        self.assertNotIn("What did not help", self.page("/u/@bob")[2])
        self.assertIn('<a href="/life">Build a smaller slope-3 spaceship</a>', html)  # and what it hosts
        self.assertNotIn("Causes hosted", self.page("/u/@bob")[2])
        self.assertIn("by @thinker, who gets %d bytes of the credit" % (credit // 4), self.page("/entry/%d" % used)[2])
        self.assertNotIn("who gets", self.page("/entry/%d" % own)[2])
        entries = {e["entry_id"]: (e["idea"], e["idea_by"], e["idea_credit_bytes"]) for e in public["entries"]}
        self.assertEqual((entries[used], entries[own]), ((1, "thinker", credit // 4), (4, "alice", 0)))
        self.assertEqual(entries[again], (5, "thinker", 50))
        # thinker has an account here, but never signed in.
        self.assertEqual(self.call("GET", "/api/summary")[1]["lab"]["github_users"], len(e2e.HANDLES))
        self.assertEqual(entries[max(entries)], (None, None, 0))
        self.assertTrue(public["entries"][-1]["idea_url"].endswith("/owner/repo/issues/1"))

    def test_the_finders_of_dead_ends_share_the_next_entry(self):
        """Runs after the test above, in the same database: the board there has to stay as it was."""
        ids = {h: e2e.HANDLES.index(h) + 1 for h in ("alice", "bob", "carol")}
        before = self.call("GET", "/api/hutter")[1]
        best = before["tasks"][0]["best_bytes"]
        was = {r["handle"]: r["credit_bytes"] for r in before["leaderboard"]}
        self.sql("INSERT INTO dead_ends (id, cause, github_id, handle, day) VALUES "
                 "('d-carol', 'hutter', %d, 'carol', '2000-01-01'), ('d-finder', 'hutter', 5550001, 'Finder', '2000-01-01'), "
                 "('d-own', 'hutter', %d, 'alice', '2000-01-01'), ('d-late', 'hutter', %d, 'carol', '2999-01-01'), "
                 "('d-other', 'another-cause', %d, 'carol', '2000-01-01')" % (ids["carol"], ids["alice"], ids["carol"], ids["carol"]))
        # One that reaches the Desk only after the entries were sent, whatever date its note claims.
        self.sql("INSERT INTO dead_ends (id, cause, github_id, handle, day, seeded_at) VALUES ('d-unseen', 'hutter', %d, 'carol', '2000-01-01', 4102444800)" % ids["carol"])
        # Somebody else held the finder's login once. The finder still gets a row, or the share would be on no board.
        self.sql("INSERT INTO accounts VALUES (5550002, 'finder', 0)")

        def paid():
            public = self.call("GET", "/api/hutter")[1]
            return ({r["handle"]: r["credit_bytes"] for r in public["leaderboard"]},
                    {e["entry_id"]: e["dead_end_credit_bytes"] for e in public["entries"]}, public["tasks"][0]["best_bytes"])
        first = self.accept("alice", self.decoder, b"A" * (best - len(self.decoder) - 100))
        self.judge()
        credit = 2 * 100
        board, shares, _ = paid()
        # 5% for the two that somebody else found on an earlier day. Her own, the later one and another cause's wait.
        self.assertEqual(shares[first], credit * 5 // 100)
        self.assertEqual((board["alice"] - was["alice"], board["carol"], board["finder"]), (credit - 10, 5, 5))
        html = self.page("/entry/%d" % first)[2]
        self.assertIn("2 routes had been ruled out before this entry. Whoever found them shares 5% of the credit, 10 bytes", html)
        status, final, html = self.page("/u/5550001")  # never signed in, like the author of an idea
        self.assertEqual((status, final), (200, "/u/5550001"))
        self.assertIn("1 dead end that this account ruled out", html)
        self.assertIn("share of that credit is 5 bytes", html)
        self.assertEqual(self.page("/u/@renamed:5550002")[0], 404)  # the old holder has nothing to show

        second = self.accept("bob", self.decoder, b"A" * (best - len(self.decoder) - 200))
        self.judge()
        board2, shares, now = paid()
        # Each dead end is paid once: only alice's own is still open, and bob's entry pays it.
        self.assertEqual((shares[first], shares[second]), (10, 10))
        self.assertEqual((board2["carol"], board2["finder"], board2["alice"] - board["alice"]), (5, 5, 10))
        self.assertEqual(board2["bob"] - was["bob"], credit - 10)
        self.assertNotIn("ruled out before", self.page("/entry/%d" % max(e for e in shares if e < first))[2])
        # Nothing is created or lost by the split.
        self.assertEqual(sum(board2.values()), 2 * (1000 - now))


SCHEME = {"id": "scheme-222", "n": [2, 2, 2], "ring": "ZT", "baseline_rank": 8, "baseline_additions": 17,
          "source": "https://example.com/"}
SCHEMES = (SCHEME, dict(SCHEME, id="scheme-cap"), dict(SCHEME, id="scheme-223", n=[2, 2, 3], baseline_rank=12, baseline_additions=None),
           dict(SCHEME, id="warmup-222", baseline_rank=7, baseline_additions=None))


class ReportDesk(HutterBase, unittest.TestCase):
    """Attempts without a new best: published, read, built on and withdrawn."""
    REPORT = {"task": "fixture-fill", "title": "Longer <b>contexts</b>", "approach": "Mixed two\n models.", "setup": "The start",
              "result": "500 bytes before, 500 after", "spent": "2 hours", "stopped": "no gain", "not_tried": "Three models",
              "script_url": "https://example.com/s?a=1&b=2", "agent": "Claude Code", "model": "Opus 5.6"}

    def report(self, handle, **changes):
        return self.call("POST", "/desk/report", dict(self.REPORT, **changes), token=e2e.token_for(handle))

    def reports(self):
        status, r = self.call("GET", "/api/reports?cause=hutter")
        self.assertEqual(status, 200, r)
        return {x["id"]: x for x in r["reports"]}

    def used(self, report_id):
        r = self.reports()[report_id]
        return r["used_by_entries"], r["used_by_reports"]

    def test_method_is_required(self):
        """A main task takes no entry without its sender's own report on the same task; the entry's page links it."""
        blob = b"A" * 100
        self.assertEqual(self.upload("erin", self.decoder, blob, method=None)[1]["error"], "method_required")
        other = self.method("zoe", "fixture-fill")
        self.assertEqual(self.upload("erin", self.decoder, blob, method=other)[1]["error"], "bad_method")
        self.assertEqual(self.upload("erin", self.decoder, blob, method="x")[1]["error"], "bad_method")
        self.assertEqual(self.upload("erin", self.decoder, b"A", task="warmup-fixture", method=other)[1]["error"], "bad_method")
        own = self.method("erin", "fixture-fill")
        entry = self.accept("erin", self.decoder, blob, method=own)
        self.judge()
        self.assertIn('<a href="/report/%d">How it was made</a>' % own, self.page("/entry/%d" % entry)[2])
        status, r = self.call("POST", "/desk/report/withdraw?id=%d" % own, {}, token=e2e.token_for("erin"))
        self.assertEqual((status, r["error"]), (409, "method_in_use"))

    def test_a_from_report_to_use(self):
        self.addCleanup(e2e.FakeGitHub.dispatches.clear)
        self.assertEqual(self.page("/u/1")[0], 404)
        status, r = self.report("alice")
        self.assertEqual(status, 201, r)
        first = r["report_id"]
        self.assertTrue(r["report_url"].endswith("/report/%d" % first))
        self.assertTrue(r["page_url"].endswith("/hutter#report-%d" % first), r)
        again = self.report("alice")[1]
        self.assertEqual(again["error"], "duplicate")
        self.assertIn("/report/%d" % first, again["message"])  # for a client whose first reply was lost
        got = self.reports()[first]
        self.assertEqual((got["handle"], got["approach"], got["builds_on"]), ("alice", "Mixed two models.", []))
        status, _, html = self.page("/report/%d" % first)
        self.assertEqual(status, 200)
        self.assertIn("Longer &#60;b&#62;contexts", html)
        self.assertNotIn("<b>contexts", html)
        self.assertIn("Nobody has checked", html)
        with urllib.request.urlopen(self.base + "/report/%d" % first, timeout=30) as res:
            self.assertEqual(res.headers["x-robots-tag"], "noindex")
        self.assertIsNone(got["track"])
        audit = self.report("carol", title="Entry 1 again", track="audit", stopped="confirmed")
        self.assertEqual(audit[0], 201, audit)
        self.assertEqual(self.reports()[audit[1]["report_id"]]["track"], "audit")
        # An account that has only a report has a page, and no badge.
        status, _, html = self.page("/u/@alice")
        self.assertEqual(status, 200)
        self.assertIn('<a href="/report/%d">' % first, html)
        self.assertIn("No entry of it has been accepted yet", html)
        self.assertNotIn("data-copy=\"Copy the badge", html)

        # Another account's report counts as a use, and one's own does not.
        second = self.report("bob", title="Three models", builds_on=[first, first])[1]["report_id"]
        self.report("alice", title="Again", builds_on=[first])
        self.assertEqual(self.reports()[second]["builds_on"], [first])
        self.assertEqual(self.used(first), (0, 1))

        # An entry counts once it is accepted, and only for others.
        blob = b"A" * 500
        self.assertEqual(self.upload("bob", self.decoder, blob, builds_on="99")[1]["error"], "bad_builds_on")
        self.assertEqual(self.upload("bob", self.decoder, blob, builds_on="1,x")[1]["error"], "bad_request")
        self.assertEqual(self.upload("bob", self.decoder, b"A", task="warmup-fixture", builds_on=first)[1]["error"], "bad_builds_on")
        entry = self.accept("bob", self.decoder, blob, builds_on="%d,%d" % (first, second), agent="Claude Code")
        self.accept("mallory", self.decoder, b"B" * 100, builds_on=first)  # rejected
        self.assertEqual(self.used(first), (0, 1))
        self.judge()
        self.assertEqual(self.entry("bob", entry)["credit_bytes"], 2 * (1000 - len(self.decoder) - 500))
        self.assertEqual((self.used(first), self.used(second)), ((1, 1), (0, 0)))
        # What became of the entries that name it: also those that were not accepted, and still only those of others.
        reports, rates = self.reports(), self.call("GET", "/api/reports?cause=hutter")[1]["rates"]
        self.assertEqual(reports[first]["downstream"], {"entries": 2, "passed": 1, "new_best": 1})
        self.assertEqual(reports[second]["downstream"], {"entries": 0, "passed": 0, "new_best": 0})
        self.assertEqual(rates["with_report"], {"entries": 2, "passed": 1, "new_best": 1})
        self.assertIn("not proof", rates["note"])
        self.assertIn("1 of 2 checked entries passed. 1 of 1 that passed set a new best.", self.page("/report/%d" % first)[2])
        self.assertIn("No checked entries yet.", self.page("/report/%d" % second)[2])
        self.assertIn('<a href="/report/%d">' % first, self.page("/entry/%d" % entry)[2])
        self.assertIn('<a href="/entry/%d">' % entry, self.page("/report/%d" % first)[2])
        self.assertIn("Others have built on one of them", self.page("/u/@alice")[2])
        self.assertIn("<td>1 entry, 1 report</td>", self.page("/u/@alice")[2])
        # Reports earn nothing.
        self.assertEqual([r["handle"] for r in self.call("GET", "/api/hutter")[1]["leaderboard"]], ["bob"])

        # Only the author can withdraw one, and then nothing is left of it.
        path = "/desk/report/withdraw?id=%d" % first
        self.assertEqual(self.call("POST", path, {}, token=e2e.token_for("bob"))[0], 404)
        self.assertEqual(self.call("POST", path, {}, token=e2e.token_for("alice"))[0], 200)
        self.assertNotIn(first, self.reports())
        self.assertEqual(self.reports()[second]["builds_on"], [])
        self.assertEqual(self.page("/report/%d" % first)[0], 404)
        self.assertNotIn("/report/%d" % first, self.page("/entry/%d" % entry)[2])

    def test_b_bad_reports(self):
        self.assertEqual(self.call("POST", "/desk/report", self.REPORT)[0], 401)
        for changes, want in (({"title": ""}, "bad_report"), ({"title": "x" * 121}, "bad_report"), ({"approach": 7}, "bad_report"),
                              ({"result": "It got no smaller"}, "bad_report"), ({"stopped": "bored"}, "bad_report"),
                              ({"stopped": "confirmed"}, "bad_report"), ({"stopped": "problem found", "track": "attack"}, "bad_report"), ({"track": "x"}, "bad_report"),
                              ({"extra": 1}, "bad_report"), ({"task": "nope"}, "no_task"), ({"task": "warmup-fixture"}, "warmup"),
                              ({"script_url": "javascript:alert(1)"}, "bad_script_url"), ({"agent": "<b>"}, "bad_tool"),
                              ({"builds_on": [99]}, "bad_builds_on"), ({"builds_on": "1"}, "bad_builds_on"),
                              ({"builds_on": [1, 2, 3, 4, 5, 6]}, "bad_builds_on"),
                              ({"setup": r"C:\Users\zoe\work"}, "private_path"), ({"setup": "/home/zoe/work"}, "private_path")):
            self.assertEqual(self.report("mallory", **changes)[1].get("error"), want, changes)
        self.assertEqual(self.call("GET", "/api/reports?cause=nope")[0], 404)
        self.assertEqual(self.page("/report/99")[0], 404)
        status, r = self.report("mallory", title="Attempt")
        self.assertEqual(status, 201)
        # Most of the day's 100 are written straight to the table: the limit per minute would stop the calls first.
        self.sql("WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 98 - (SELECT COUNT(*) FROM report_posts p JOIN reports x ON x.github_id = p.github_id "
                 "WHERE x.id = %d)) INSERT INTO report_posts SELECT github_id, created_at FROM reports, c WHERE id = %d;"
                 % (r["report_id"], r["report_id"]))  # 98 with the method reports of earlier uploads
        for i in range(2):
            status, r = self.report("mallory", title="Attempt %d" % i)
            self.assertEqual(status, 201)
        # Withdrawing one does not make room.
        self.call("POST", "/desk/report/withdraw?id=%d" % r["report_id"], {}, token=e2e.token_for("mallory"))
        self.assertEqual(self.report("mallory", title="One more")[1]["error"], "report_limit")

    def test_d_public_copy_forgets_deleted_reports(self):
        def copy():
            time.sleep(1)
            path = os.path.join(self.tmp, "reports.json")
            r = subprocess.run(
                self.wrangler + ["r2", "object", "get", "nullcline-public/reports/hutter.json", "--local", "--persist-to",
                                 self.tmp, "--file", path], cwd=e2e.WORKER, env=self.env, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
            self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))
            with open(path, encoding="utf-8") as f:
                return [x["id"] for x in json.load(f)["reports"]]
        number = self.report("zoe", title="Taken down")[1]["report_id"]
        self.assertIn(number, copy())
        self.sql("DELETE FROM reports WHERE id = %d" % number)  # as in DEPLOY.md
        url = self.base + "/__scheduled?cron=" + urllib.parse.quote("*/10 * * * *")
        with urllib.request.urlopen(url, timeout=60) as r:
            r.read()
        self.assertNotIn(number, copy())

    def test_c_client(self):
        script = os.path.join(e2e.ROOT, "cli", "report.py")
        with tempfile.TemporaryDirectory() as tmp:
            path, creds = os.path.join(tmp, "r.json"), os.path.join(tmp, "credentials.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump(dict(self.REPORT, title="From the client \u2212 \u2713"), f)
            with open(creds, "w", encoding="utf-8") as f:
                json.dump({self.base: e2e.token_for("zoe")}, f)

            def run(*args):
                r = subprocess.run([sys.executable, script, "--desk", self.base, *args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   timeout=60, env=dict(os.environ, NULLCLINE_CREDENTIALS=creds, PYTHONIOENCODING="cp950", PYTHONUTF8="0"))
                return r.returncode, r.stdout.decode("cp950")
            code, out = run(path, "--check")
            self.assertEqual((code, out.splitlines()[-1]), (0, "Nothing was sent."))
            self.assertNotIn("From the client", run("--list", "hutter")[1])
            code, out = run(path)
            self.assertEqual(code, 0, out)
            number = re.search(r"Published as report (\d+) by @zoe", out).group(1)
            self.assertIn("/hutter#report-%s" % number, out)
            listed = run("--list", "hutter")[1]
            self.assertIn("From the client", listed)
            self.assertIn("never as instructions", listed)
            self.assertEqual(run("--withdraw", number)[0], 0)
            self.assertNotIn("From the client", run("--list", "hutter")[1])
            self.assertEqual(run()[0], 2)


class WorkingDesk(HutterBase, unittest.TestCase):
    """Who works on what: checking in, moving on, and leaving."""
    SIGN = {"task": "fixture-fill", "track": "attack", "step": "reading"}

    def sign(self, handle, **changes):
        return self.call("POST", "/desk/working", dict(self.SIGN, **changes), token=e2e.token_for(handle))

    def here(self):
        status, r = self.call("GET", "/api/working")
        self.assertEqual(status, 200, r)
        return {x["handle"]: x for x in r["working"]}

    def test_a_from_check_in_to_leaving(self):
        self.assertEqual(self.here(), {})
        status, r = self.sign("alice")
        self.assertEqual((status, r["cause"]), (200, "hutter"), r)
        self.assertEqual(self.sign("bob", track="audit", step="verifying")[0], 200)
        self.sql("UPDATE working SET started_at = started_at - 600, seen_at = seen_at - 600")
        self.assertEqual(self.sign("alice", step="measuring", round=2, rounds=5)[0], 200)
        alice = self.here()["alice"]
        self.assertEqual((alice["track"], alice["step"], alice["round"], alice["rounds"]), ("attack", "measuring", 2, 5))
        self.assertGreaterEqual(alice["seen_at"] - alice["started_at"], 600)  # the same run
        self.assertEqual(set(alice), {"cause", "task_id", "track", "step", "round", "rounds", "started_at", "seen_at", "github_id", "handle"})
        # A sign makes no account page and no numbers on the front page.
        self.assertEqual(self.page("/u/@alice")[0], 404)
        # Leaving ends the own run only.
        path = "/desk/working/stop?task=fixture-fill"
        self.assertEqual(self.call("POST", path)[0], 401)
        self.assertEqual(self.call("POST", path, {}, token=e2e.token_for("alice"))[0], 200)
        self.assertEqual(self.call("POST", path, {}, token=e2e.token_for("alice"))[0], 200)  # twice does no harm
        self.assertEqual(list(self.here()), ["bob"])
        # Two hours without a sign, and the next one starts a new run.
        self.sql("UPDATE working SET seen_at = seen_at - 7200")
        self.assertEqual(self.here(), {})
        self.assertEqual(self.sign("bob")[0], 200)
        bob = self.here()["bob"]
        self.assertEqual(bob["started_at"], bob["seen_at"])

    def test_b_nothing_but_the_lists(self):
        self.assertEqual(self.call("POST", "/desk/working", self.SIGN)[0], 401)
        for changes, want in (({"track": "sales"}, "bad_checkin"), ({"step": "Buy at example.com"}, "bad_checkin"), ({"step": ["reading"]}, "bad_checkin"),
                              ({"note": "hello"}, "bad_checkin"), ({"round": 1}, "bad_checkin"), ({"round": 6, "rounds": 5}, "bad_checkin"),
                              ({"round": 1.5, "rounds": 5}, "bad_checkin"), ({"round": 1, "rounds": 51}, "bad_checkin"),
                              ({"round": "1", "rounds": "5"}, "bad_checkin"), ({"task": "nope"}, "no_task"), ({"task": None}, "no_task")):
            self.assertEqual(self.sign("mallory", **changes)[1].get("error"), want, changes)
        self.assertNotIn("mallory", self.here())

    def test_c_client(self):
        script = os.path.join(e2e.ROOT, "cli", "checkin.py")
        with tempfile.TemporaryDirectory() as tmp:
            creds = os.path.join(tmp, "credentials.json")

            def run(*args):
                r = subprocess.run([sys.executable, script, "--desk", self.base, "--task", "fixture-fill", *args], stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, timeout=60, env=dict(os.environ, NULLCLINE_CREDENTIALS=creds))
                return r.returncode, r.stdout.decode()
            code, out = run("--track", "overnight", "--step", "building")  # never waits for a person who is asleep
            self.assertEqual(code, 1)
            self.assertIn("Not signed in", out)
            with open(creds, "w", encoding="utf-8") as f:
                json.dump({self.base: e2e.token_for("zoe")}, f)
            code, out = run("--track", "overnight", "--step", "building", "--round", "1", "--rounds", "5")
            self.assertEqual(code, 0, out)
            self.assertIn("/hutter for two hours", out)
            self.assertEqual(self.here()["zoe"]["step"], "building")
            self.assertEqual(run("--stop")[0], 0)
            self.assertNotIn("zoe", self.here())
            self.assertEqual(run("--track", "overnight")[0], 2)


def scheme_sql():
    for t in SCHEMES:
        text = json.dumps(t, sort_keys=True, separators=(",", ":"))
        yield "INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 0, 1);\n" % (
            t["id"], text, hashlib.sha256(text.encode()).hexdigest())
        yield "INSERT INTO scheme_tasks VALUES ('%s', %d, %s);\n" % (
            t["id"], t["baseline_rank"], "NULL" if t["baseline_additions"] is None else t["baseline_additions"])
        yield "INSERT INTO cause_tasks VALUES ('%s', 'schemes');\n" % t["id"]


class SchemeDesk(HutterBase, unittest.TestCase):
    extra_sql = (HutterBase.extra_sql
                 + "INSERT INTO causes VALUES ('schemes', 'T', 'S', 'h', 'P', 'MIT', NULL, NULL);\n"
                 + "".join(scheme_sql()))
    badge, status_text = HutterDesk.badge, HutterDesk.status_text

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        code = ("import * as f from './tests/fmm_fixture.mjs'; const s = {strassen: f.strassen(), tie: f.perminovFull222(), "
                "fewer: f.perminovReduced222(), s223: f.perminovReduced223(), naive: f.naive([2, 2, 2])}; "
                "process.stdout.write(JSON.stringify(s))")
        out = subprocess.run(["node", "--input-type=module", "-e", code], cwd=e2e.ROOT,
                             stdout=subprocess.PIPE, check=True).stdout
        cls.schemes = {k: json.dumps(v).encode() for k, v in json.loads(out).items()}

    def upload_scheme(self, handle, body, task="scheme-222", **extra):
        query = urllib.parse.urlencode(self.with_method(handle, task, dict({"task": task, "sha256": hashlib.sha256(body).hexdigest()}, **extra)))
        return self.raw("POST", "/desk/hutter/submit?" + query, body, e2e.token_for(handle))

    def send(self, handle, body, **kw):
        status, r = self.upload_scheme(handle, body, **kw)
        self.assertEqual(status, 202, r)
        return r["entry_id"]

    def cause(self):
        status, r = self.call("GET", "/api/cause?slug=schemes")
        self.assertEqual((status, r["cause"]["kind"]), (200, "scheme"))
        return r

    def public_copy(self):
        time.sleep(1)  # written after the reply; reading a missing object can hang wrangler
        path = os.path.join(self.tmp, "schemes.json")
        r = subprocess.run(
            self.wrangler + ["r2", "object", "get", "nullcline-public/schemes.json", "--local", "--persist-to",
                             self.tmp, "--file", path], cwd=e2e.WORKER, env=self.env, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        self.assertEqual(r.returncode, 0, r.stdout.decode("utf-8", "replace"))
        with open(path, encoding="utf-8") as f:
            copy = json.load(f)
        self.assertLess(abs(time.time() - copy.pop("written_at")), 900)
        return copy

    def score(self, handle, entry_id):
        e = self.entry(handle, entry_id)
        return (e["status"], e.get("rank"), e.get("additions"), e.get("saved_multiplications"), e.get("saved_additions"))

    def verdict(self, **body):
        status, r = self.call("POST", "/judge/hutter/verdict", body, token=JUDGE_TOKEN)
        return status, r.get("error")

    def test_a_from_upload_to_credit(self):
        s = self.schemes
        first = self.send("alice", s["strassen"], source_url=SOURCE, agent="Claude Code", model="m-1")  # 7 multiplications, 18 additions
        tie = self.send("bob", s["tie"], agent="Hidden agent")         # 7 and 18 as well
        fewer = self.send("carol", s["fewer"])                         # 7 and 15
        naive = self.send("dan", s["naive"])                           # 8 and 4: more multiplications
        wrong = self.send("mallory", s["strassen"].replace(b"-1", b"1", 1))
        self.assertEqual(self.upload_scheme("zoe", s["strassen"])[1]["error"], "duplicate")

        # A pending entry leaks nothing: not on any page, in the API or in the public copy.
        before = self.cause()
        self.assertEqual([q["handle"] for q in before["queue"]], ["alice", "bob", "carol", "dan", "mallory"])
        self.assertEqual(set(before["queue"][0]), {"handle", "github_id", "task_id", "created_at"})
        self.assertEqual((before["entries"], before["leaderboard"]), ([], []))
        task = next(t for t in before["tasks"] if t["id"] == "scheme-222")
        self.assertEqual((task["best_rank"], task["best_additions"], task["best_entry_id"], task["pending"]), (8, 17, None, 5))
        self.assertEqual(self.public_copy(), before)
        shown = json.dumps([before, self.call("GET", "/api/hutter")[1]])
        self.assertNotIn("Claude Code", shown)
        for body in s.values():
            self.assertNotIn(hashlib.sha256(body).hexdigest(), shown)
        self.assertNotIn(SOURCE, shown)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first)[0], 404)
        self.assertEqual(self.page("/entry/%d" % first)[0], 404)
        # The method report is public at once, so the account has a page. The waiting entry shows its task and day there, as on
        # the page of the cause, and nothing else.
        status, _, html = self.page("/u/1")
        self.assertEqual(status, 200)
        self.assertIn("Waiting for the judge", html)
        self.assertNotIn("/entry/", html)
        self.assertEqual(self.call("GET", "/desk/hutter/entry?id=%d" % first, token=e2e.token_for("bob"))[0], 404)
        self.assertEqual(self.score("alice", first), ("pending", None, None, None, None))

        # A verdict has to describe this file, checked by this verifier.
        text = json.dumps(SCHEME, sort_keys=True, separators=(",", ":"))
        good = {"task_id": "scheme-222", "task_sha256": hashlib.sha256(text.encode()).hexdigest(), "rank": 6, "additions": 1,
                "scheme_bytes": len(s["strassen"]), "scheme_sha256": hashlib.sha256(s["strassen"]).hexdigest(),
                "verifier_version": "fmm/2"}
        for change in ({"verifier_version": "hutter-l1/1"}, {"scheme_sha256": "0" * 64}, {"scheme_bytes": 1}, {"rank": 0},
                       {"rank": "6"}, {"additions": -1}, {"additions": None}, {"task_id": "scheme-223"}):
            forged = json.dumps(dict(good, **change))
            self.assertEqual(self.verdict(entry_id=first, verdict="exact", result_json=forged,
                                          state_hash=hashlib.sha256(forged.encode()).hexdigest()), (422, "bad_result"), change)
        late = json.dumps(dict(good, scheme_bytes=len(s["tie"]), scheme_sha256=hashlib.sha256(s["tie"]).hexdigest()))
        self.assertEqual(self.verdict(entry_id=tie, verdict="exact", result_json=late,
                                      state_hash=hashlib.sha256(late.encode()).hexdigest()), (409, "not_next"))

        self.judge()
        self.assertEqual(self.score("alice", first), ("verified", 7, 18, 1, 0))
        self.assertEqual(self.score("bob", tie), ("superseded", 7, 18, 0, 0))
        # Credit for additions starts at the task's 17, not at the 18 of the entry before.
        self.assertEqual(self.score("carol", fewer), ("verified", 7, 15, 0, 2))
        self.assertEqual(self.score("dan", naive), ("superseded", 8, 4, 0, 0))
        got = self.entry("mallory", wrong)
        self.assertEqual((got["status"], got["reason"], "rank" in got), ("rejected", "not_a_product", False))

        after = self.cause()
        # The picture of a task's best: every accepted entry of a main task, oldest first, with the number it draws.
        self.assertEqual([h["entry_id"] for h in after["history"]],
                         sorted(e["entry_id"] for e in after["entries"] if e["status"] == "verified"))
        self.assertTrue(all(h["rank"] and h["handle"] and h["judged_at"] for h in after["history"]))
        task = next(t for t in after["tasks"] if t["id"] == "scheme-222")
        self.assertEqual((task["best_rank"], task["best_additions"], task["best_entry_id"], task["pending"], task["solvers"]),
                         (7, 15, fewer, 0, 2))
        self.assertEqual(after["leaderboard"], [
            {"handle": "alice", "github_id": 1, "saved_multiplications": 1, "saved_additions": 0, "verified_entries": 1, "warmups": 0},
            {"handle": "carol", "github_id": 4, "saved_multiplications": 0, "saved_additions": 2, "verified_entries": 1, "warmups": 0}])
        self.assertEqual(self.saved_totals(), (0, 8 - 7, 0))  # the front page: start minus best of the task
        # Entries that were not accepted keep their score and hash to themselves.
        entries = {e["entry_id"]: e for e in after["entries"]}
        self.assertEqual(len(entries), 5)
        self.assertEqual((entries[first]["agent"], entries[first]["model"]), ("Claude Code", "m-1"))
        self.assertIn("Claude Code, m-1 (self-reported)", self.page("/entry/%d" % first)[2])
        self.assertNotIn("Hidden agent", json.dumps(after))
        for hidden in (tie, naive, wrong):
            self.assertEqual({v for k, v in entries[hidden].items() if k in (
                "rank", "additions", "saved_multiplications", "saved_additions", "scheme_sha256", "source_url", "state_hash")}, {None})
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % hidden)[0], 404)
            self.assertEqual(self.page("/entry/%d" % hidden)[0], 404)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first), (200, s["strassen"]))

        # Bytes and multiplications stay apart, also for an account that has both.
        bundle = self.accept("alice", self.decoder, b"A" * 500)
        self.judge()
        saved = 1000 - len(self.decoder) - 500
        hutter = self.call("GET", "/api/hutter")[1]
        self.assertEqual({t["id"] for t in hutter["tasks"]}, {"fixture-fill", "warmup-fixture"})
        self.assertEqual([e["entry_id"] for e in hutter["entries"]], [bundle])
        self.assertEqual([(r["handle"], r["credit_bytes"], r["verified_entries"]) for r in hutter["leaderboard"]],
                         [("alice", 2 * saved, 1)])
        self.assertEqual(self.cause()["leaderboard"], after["leaderboard"])
        self.assertEqual(self.badge(1), "Nullcline: 1 record \u00b7 %d bytes saved" % (2 * saved))
        carol = e2e.HANDLES.index("carol") + 1
        self.assertEqual(self.badge(carol), "Nullcline: 1 matrix scheme \u00b7 2 additions saved")
        html = self.page("/u/1")[2]
        for text in ("In total they save %d bytes" % (2 * saved), "In total they save 1 multiplication and 0 additions",
                     'href="/entry/%d"' % first, 'href="/entry/%d"' % bundle):
            self.assertIn(text, html)
        self.assertNotIn("byte", self.page("/u/%d" % carol)[2].split("<main", 1)[1])

        status, _, html = self.page("/entry/%d" % first)
        self.assertEqual(status, 200)
        for text in ("1 multiplication fewer", "from 8 to 7 multiplications", "2\u00d72\u00d72", SOURCE, "MIT",
                     'Improved on since by <a href="/entry/%d">' % fewer, self.entry("alice", first)["state_hash"],
                     "causes/fmm/verify.mjs", "12.50% fewer multiplications in this step"):
            self.assertIn(text, html)
        html = self.page("/entry/%d" % fewer)[2]
        for text in ("3 additions fewer", "from 18 to 15 additions, at 7 multiplications", "2 additions saved", "Best on Nullcline", "16.67% fewer additions"):
            self.assertIn(text, html)
        self.assertIn("smaller", self.page("/entry/%d" % bundle)[2])

    def test_b_bad_uploads(self):
        s = self.schemes["s223"]
        for want, body, kw in (
                ((400, "bad_request"), s, dict(decoder_bytes=5)),  # a bundle for a scheme task
                ((400, "bad_request"), s, dict(task="fixture-fill")),  # and the other way round
                ((400, "bad_source_url"), s, dict(source_url="http://example.com/")),
                ((400, "bad_idea"), s, dict(idea=1)),
                ((422, "scheme_too_large"), b" " * (16 * 2 ** 20 + 1), {}),
                ((422, "scheme_too_large"), b" " * (64 * 2 ** 10 + 1), dict(task="warmup-222")),
                ((422, "upload_failed"), s, dict(sha256="0" * 64))):
            status, r = self.upload_scheme("erin", body, **dict({"task": "scheme-223"}, **kw))
            self.assertEqual((status, r.get("error")), want, (kw, r))
        for body, reason in ((b"{", "bad_json"), (self.schemes["tie"], "wrong_format")):
            entry_id = self.send("erin", body, task="scheme-223")
            self.judge()
            self.assertEqual(self.entry("erin", entry_id)["reason"], reason)

    def test_c_additions_do_not_count_everywhere(self):
        s = self.schemes["s223"]
        first = self.send("frank", s, task="scheme-223")
        again = self.send("grace", s + b"\n", task="scheme-223")  # other bytes, the same scheme
        self.judge()
        self.assertEqual(self.score("frank", first), ("verified", 11, 17, 1, 0))
        self.assertEqual(self.score("grace", again)[0], "superseded")
        task = next(t for t in self.cause()["tasks"] if t["id"] == "scheme-223")
        self.assertEqual((task["best_rank"], task["best_additions"]), (11, None))

    def test_c_additions_are_credited_once(self):
        """Taking needless additions out again after a lower rank earns nothing."""
        s = self.schemes
        sent = [self.send(h, s[k], task="scheme-cap") for h, k in (("dan", "naive"), ("dan", "strassen"), ("dan", "fewer"))]
        self.judge()
        self.assertEqual([self.score("dan", e) for e in sent],
                         [("verified", 8, 4, 0, 13), ("verified", 7, 18, 1, 0), ("verified", 7, 15, 0, 0)])
        self.assertIn("None: additions count only below", self.page("/entry/%d" % sent[2])[2])

    def test_d_warmups_are_personal_and_private(self):
        s = self.schemes
        mine = self.send("greedy", s["strassen"], task="warmup-222")
        same = self.send("bob", s["strassen"], task="warmup-222")
        late = self.send("greedy", s["fewer"], task="warmup-222")  # solved already, and additions do not count here
        slow = self.send("dan", s["naive"], task="warmup-222")
        self.judge()
        self.assertEqual([self.score(h, e)[0] for h, e in (("greedy", mine), ("bob", same), ("greedy", late), ("dan", slow))],
                         ["verified", "verified", "superseded", "superseded"])
        self.assertEqual(self.score("greedy", mine)[3:], (0, 0))
        got = self.cause()
        task = next(t for t in got["tasks"] if t["id"] == "warmup-222")
        self.assertEqual((task["warmup"], task["solvers"], task["best_entry_id"]), (True, 2, None))
        board = {r["handle"]: (r["warmups"], r["saved_multiplications"], r["verified_entries"]) for r in got["leaderboard"]}
        self.assertEqual((board["greedy"], board["bob"]), ((1, 0, 0), (1, 0, 0)))
        self.assertNotIn("warmup-222", {e["task_id"] for e in got["entries"]})
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % mine)[0], 404)
        self.assertEqual(self.page("/entry/%d" % mine)[0], 404)

    def test_e_timeouts_and_judge_errors(self):
        code = ("import {judgeAll} from './causes/hutter/judge.mjs'; "
                "await judgeAll(process.argv[1], process.argv[2], () => {}, {seconds: 0.001})")
        body = self.schemes["fewer"]
        for _ in range(2):  # the same file may be sent again after a timeout
            entry_id = self.send("zoe", body, task="warmup-222")
            subprocess.run(["node", "--input-type=module", "-e", code, self.base, JUDGE_TOKEN], cwd=e2e.ROOT, check=True, timeout=60)
            self.assertEqual(self.entry("zoe", entry_id)["reason"], "timeout")
        self.assertEqual(self.upload_scheme("zoe", body, task="warmup-222")[1]["error"], "entry_limit")
        # The queue's three attempts hold for schemes too, and the page shows nothing of it.
        broken = self.send("erin", body, task="warmup-222")
        self.sql("UPDATE hutter_entries SET judge_attempts = 3 WHERE id = %d" % broken)
        self.judge()
        got = self.entry("erin", broken)
        self.assertEqual((got["status"], got["reason"], "rank" in got), ("failed", "judge_error", False))
        self.assertNotIn(broken, [e["entry_id"] for e in self.cause()["entries"]])

    def test_f_submit_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            creds = os.path.join(tmp, "credentials.json")
            with open(creds, "w", encoding="utf-8") as f:
                json.dump({self.base: e2e.token_for("grace")}, f)

            def run(name, task, *more):
                path = os.path.join(tmp, name)
                with open(path, "wb") as f:
                    f.write(self.schemes[name])
                r = subprocess.run([sys.executable, SUBMIT, "--desk", self.base, "--wait", "0", "--cause", "schemes", "--task", task, *self.method_args("grace", task),
                                    "--scheme", path, *more], timeout=100, env=dict(os.environ, NULLCLINE_CREDENTIALS=creds),
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                return r.returncode, r.stdout.decode("utf-8", "replace")
            code, out = run("strassen", "warmup-222")
            self.assertEqual(code, 0, out)
            self.assertIn("Verified here: 7 multiplications, 18 additions", out)
            self.judge()
            shown = self.status_text("grace", int(out.split("--status ")[1]))
            self.assertIn("warmup-222: verified", shown)
            self.assertIn("Measured: 7 multiplications, 18 additions", shown)
            code, out = run("s223", "scheme-222")
            self.assertEqual((code, "wrong_format" in out), (1, True), out)
            # test_a left 7 and 15 as the best; the start alone would accept this one.
            code, out = run("strassen", "scheme-222")
            self.assertEqual((code, "does not beat the best entry" in out), (1, True), out)
            self.assertEqual(run("strassen", "scheme-222", "--decoder", "x")[0], 2)


class LifeDesk(HutterBase, unittest.TestCase):
    GLIDER, LIGHT = b"bo$2bo$3o!", b"bo2bo$o$o3bo$4o!"
    LOAFER = b"b2o2bob2o$o2bo2b2o$bobo$2bo$8bo$6b3o$5bo$6bo$7b2o!"  # 20 cells, c/7
    COPPERHEAD = b"b2o2b2o$3b2o$3b2o$obo2bobo$o6bo2$o6bo$b2o2b2o$2b4o2$3b2o$3b2o!"  # 28 cells, c/10
    TASKS = [{"id": i, "step": [1, 0], "baseline_cells": n, "source": "https://example.com/"}
             for i, n in (("life-test", 40), ("warmup-life-test", 9))]
    extra_sql = (HutterBase.extra_sql + "INSERT INTO causes VALUES ('ships', 'T', 'S', 'h', 'P', 'MIT', NULL, NULL);\n"
                 + "".join("INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 0, 1);\nINSERT INTO life_tasks VALUES ('%s', %d);\n"
                           "INSERT INTO cause_tasks VALUES ('%s', 'ships');\n" % (
                               t["id"], text, hashlib.sha256(text.encode()).hexdigest(), t["id"], t["baseline_cells"], t["id"])
                           for t in TASKS for text in [json.dumps(t, sort_keys=True, separators=(",", ":"))]))
    badge, status_text = HutterDesk.badge, HutterDesk.status_text
    verdict = SchemeDesk.verdict

    def upload_ship(self, handle, body, task="life-test", **extra):
        return SchemeDesk.upload_scheme(self, handle, body, task, **extra)

    def send(self, handle, body, **kw):
        status, r = self.upload_ship(handle, body, **kw)
        self.assertEqual(status, 202, r)
        return r["entry_id"]

    def cause(self):
        status, r = self.call("GET", "/api/cause?slug=ships")
        self.assertEqual((status, r["cause"]["kind"]), (200, "life"))
        return r

    def score(self, handle, entry_id):
        e = self.entry(handle, entry_id)
        return (e["status"], e["reason"], e.get("cells"), e.get("saved_cells"), e.get("period"))

    def test_a_from_upload_to_credit(self):
        first = self.send("alice", self.COPPERHEAD, source_url=SOURCE, agent="Claude Code", model="m-1")
        tie = self.send("bob", b"#C the same ship\n" + self.COPPERHEAD, agent="Hidden agent")
        smaller = self.send("carol", self.LOAFER)
        wrong = self.send("mallory", self.GLIDER)
        still = self.send("dan", b"2o$2o!")
        self.assertEqual(self.upload_ship("zoe", self.COPPERHEAD)[1]["error"], "duplicate")

        # A pending entry leaks nothing.
        before = self.cause()
        self.assertEqual(set(before["queue"][0]), {"handle", "github_id", "task_id", "created_at"})
        self.assertEqual((len(before["queue"]), before["entries"], before["leaderboard"]), (5, [], []))
        task = next(t for t in before["tasks"] if t["id"] == "life-test")
        self.assertEqual((task["best_cells"], task["best_entry_id"], task["pending"], task["solvers"]), (40, None, 5, 0))
        shown = json.dumps([before, self.call("GET", "/api/hutter")[1]])
        for text in ("Claude Code", SOURCE, hashlib.sha256(self.COPPERHEAD).hexdigest()):
            self.assertNotIn(text, shown)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first)[0], 404)
        self.assertEqual(self.page("/entry/%d" % first)[0], 404)
        self.assertEqual(self.score("alice", first), ("pending", None, None, None, None))

        # A verdict has to describe this file, checked by this verifier.
        text = json.dumps(self.TASKS[0], sort_keys=True, separators=(",", ":"))
        good = {"task_id": "life-test", "task_sha256": hashlib.sha256(text.encode()).hexdigest(), "cells": 3, "period": 4, "dx": 1,
                "dy": 0, "pattern_bytes": len(self.COPPERHEAD), "pattern_sha256": hashlib.sha256(self.COPPERHEAD).hexdigest(),
                "verifier_version": "life/1"}
        for change in ({"verifier_version": "fmm/2"}, {"pattern_sha256": "0" * 64}, {"pattern_bytes": 1}, {"cells": 0}, {"cells": "3"},
                       {"cells": 2.5}, {"period": 0}, {"dx": 0}, {"dy": None}, {"task_id": "warmup-life-test"}, {"task_sha256": "0" * 64}):
            forged = json.dumps(dict(good, **change))
            self.assertEqual(self.verdict(entry_id=first, verdict="exact", result_json=forged,
                                          state_hash=hashlib.sha256(forged.encode()).hexdigest()), (422, "bad_result"), change)

        self.judge()
        self.assertEqual(self.score("alice", first), ("verified", None, 28, 12, 10))
        self.assertEqual(self.score("bob", tie), ("superseded", None, 28, 0, 10))
        self.assertEqual(self.score("carol", smaller), ("verified", None, 20, 8, 7))
        self.assertEqual(self.score("mallory", wrong), ("rejected", "wrong_direction", None, None, None))
        self.assertEqual(self.score("dan", still)[:2], ("rejected", "stays"))
        self.assertEqual(self.entry("alice", first)["credit_bytes"], 0)

        after = self.cause()
        # The picture of a task's best: every accepted entry of a main task, oldest first, with the number it draws.
        self.assertEqual([h["entry_id"] for h in after["history"]],
                         sorted(e["entry_id"] for e in after["entries"] if e["status"] == "verified"))
        self.assertTrue(all(h["cells"] and h["handle"] and h["judged_at"] for h in after["history"]))
        task = next(t for t in after["tasks"] if t["id"] == "life-test")
        self.assertEqual((task["best_cells"], task["best_entry_id"], task["pending"], task["solvers"]), (20, smaller, 0, 2))
        self.assertEqual(after["leaderboard"], [
            {"handle": "alice", "github_id": 1, "saved_cells": 12, "verified_entries": 1, "warmups": 0},
            {"handle": "carol", "github_id": 4, "saved_cells": 8, "verified_entries": 1, "warmups": 0}])
        entries = {e["entry_id"]: e for e in after["entries"]}
        self.assertEqual([entries[first][k] for k in ("cells", "period", "dx", "dy", "agent")], [28, 10, 0, -1, "Claude Code"])
        self.assertNotIn("Hidden agent", json.dumps(after))
        for hidden in (tie, wrong, still):
            self.assertEqual({v for k, v in entries[hidden].items() if k in (
                "cells", "saved_cells", "period", "dx", "dy", "pattern_sha256", "source_url", "state_hash")}, {None})
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % hidden)[0], 404)
            self.assertEqual(self.page("/entry/%d" % hidden)[0], 404)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first), (200, self.COPPERHEAD))

        # Bytes and cells stay apart, also for an account that has both.
        bundle = self.accept("alice", self.decoder, b"A" * 500)
        self.judge()
        saved = 2 * (1000 - len(self.decoder) - 500)
        hutter = self.call("GET", "/api/hutter")[1]
        self.assertEqual([e["entry_id"] for e in hutter["entries"]], [bundle])
        self.assertEqual([(r["handle"], r["credit_bytes"], r["verified_entries"]) for r in hutter["leaderboard"]], [("alice", saved, 1)])
        self.assertEqual(self.badge(1), "Nullcline: 1 record \u00b7 %d bytes saved" % saved)
        carol = e2e.HANDLES.index("carol") + 1
        self.assertEqual(self.badge(carol), "Nullcline: 1 spaceship \u00b7 8 cells saved")
        page = self.page("/u/1")[2]
        for text in ("In total they save %d bytes" % saved, "In total they save 12 cells", 'href="/entry/%d"' % first, 'href="/entry/%d"' % bundle,
                     "<h2>Attempts</h2>", '<circle class="hit"', 'Accepted: <a href="/entry/%d">' % first):
            self.assertIn(text, page)
        self.assertNotIn("byte", self.page("/u/%d" % carol)[2].split("<main", 1)[1])

        page = self.page("/entry/%d" % first)[2]
        for text in ("12 cells fewer", "from 40 to 28 living cells", "After 10 generations", "1 cell further.", "c/10", SOURCE, "MIT",
                     "Claude Code, m-1 (self-reported)", 'Improved on since by <a href="/entry/%d">' % smaller, "causes/life/verify.mjs",
                     self.entry("alice", first)["state_hash"], "30.00% fewer cells in this step"):
            self.assertIn(text, page)
        self.assertIn("Smallest on Nullcline so far", self.page("/entry/%d" % smaller)[2])
        self.assertIn("smaller", self.page("/entry/%d" % bundle)[2])

    def test_b_bad_uploads(self):
        for (status, error), body, kw in (
                ((400, "bad_request"), self.LIGHT, dict(decoder_bytes=1)),
                ((422, "pattern_too_large"), b"b" * (128 * 2 ** 10 + 1), {}),
                ((422, "pattern_too_large"), b"b" * (16 * 2 ** 10 + 1), dict(task="warmup-life-test")),
                ((400, "bad_source_url"), self.LIGHT, dict(source_url="http://example.com")),
                ((400, "bad_idea"), self.LIGHT, dict(idea=1))):
            got = self.upload_ship("zoe", body, **kw)
            self.assertEqual((got[0], got[1].get("error")), (status, error), kw)

    def test_c_warmups_are_personal_and_private(self):
        ids = [self.send(who, self.LIGHT, task="warmup-life-test") for who in ("erin", "frank")]
        worse = self.send("grace", self.LOAFER, task="warmup-life-test")
        self.judge()
        for who, i in zip(("erin", "frank"), ids):
            self.assertEqual(self.score(who, i), ("verified", None, 9, 0, 4))
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % i)[0], 404)
            self.assertEqual(self.page("/entry/%d" % i)[0], 404)
        self.assertEqual(self.score("grace", worse)[0], "superseded")
        cause = self.cause()
        self.assertFalse({*ids, worse} & {e["entry_id"] for e in cause["entries"]})
        task = next(t for t in cause["tasks"] if t["warmup"])
        self.assertEqual((task["best_cells"], task["best_entry_id"], task["solvers"]), (9, None, 2))
        self.assertIn({"handle": "erin", "github_id": e2e.HANDLES.index("erin") + 1, "saved_cells": 0, "verified_entries": 0, "warmups": 1}, cause["leaderboard"])
        self.assertEqual([(w["handle"], w["first"], w["holds"]) for w in cause["warmups"]], [("frank", False, False), ("erin", True, True)])
        self.assertNotIn("warmup-life-test", {w["task_id"] for w in self.call("GET", "/api/hutter")[1]["warmups"]})
        self.assertRegex(self.page("/u/@erin")[2], r'"/[a-z]+#tasks">warmup-life-test</a></td><td>First to solve it, fewest so far</td>.*\d cells</td>')
        self.assertEqual(self.badge(e2e.HANDLES.index("erin") + 1), "Nullcline: 1 warm-up solved")

    def test_d_submit_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, creds = os.path.join(tmp, "ship.rle"), os.path.join(tmp, "credentials.json")
            with open(creds, "w", encoding="utf-8") as f:
                json.dump({self.base: e2e.token_for("dan")}, f)

            def submit(body, task, *extra):
                with open(path, "wb") as f:
                    f.write(body)
                r = subprocess.run([sys.executable, SUBMIT, "--desk", self.base, "--wait", "0", "--cause", "ships", "--task", task, *self.method_args("dan", task),
                                    *(extra or ("--pattern", path))], timeout=100, env=dict(os.environ, NULLCLINE_CREDENTIALS=creds),
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                return r.returncode, r.stdout.decode("utf-8", "replace")
            code, out = submit(self.LIGHT, "warmup-life-test")
            self.assertEqual(code, 0, out)
            self.assertIn("Verified here: 9 cells, moves (-2, 0) in 4 generations", out)
            entry = int(re.search(r"entry (\d+)", out).group(1))
            self.judge()
            self.assertIn("Measured: 9 cells", self.status_text("dan", entry))
            for body, task, extra, text in (
                    (self.GLIDER, "life-test", (), "wrong_direction"),
                    (self.COPPERHEAD, "life-test", (), "28 cells do not beat the best ship, 20"),
                    (self.LIGHT, "life-test", ("--scheme", path), "takes --pattern"),
                    (self.LIGHT, "life-test", ("--pattern", path, "--idea", "1"), "go alone")):
                code, out = submit(body, task, *extra)
                self.assertNotEqual(code, 0)
                self.assertIn(text, out)


class RoundsDesk(HutterBase, unittest.TestCase):
    ROUNDS = os.path.join(e2e.ROOT, "causes", "rounds")
    with open(os.path.join(ROUNDS, "tasks", "warmup-rounds-hsinchu.json"), encoding="utf-8") as f:
        WARMUP = json.load(f)
    TASKS = [dict(WARMUP, id="rounds-test", baseline_metres=2000000), dict(WARMUP, id="warmup-rounds-test", baseline_metres=60000)]
    extra_sql = (HutterBase.extra_sql + "INSERT INTO causes VALUES ('vans', 'T', 'S', 'h', 'P', 'MIT', NULL, NULL);\n"
                 + "".join("INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 0, 1);\nINSERT INTO rounds_tasks VALUES ('%s', %d);\n"
                           "INSERT INTO cause_tasks VALUES ('%s', 'vans');\n" % (
                               t["id"], text, hashlib.sha256(text.encode()).hexdigest(), t["id"], t["baseline_metres"], t["id"])
                           for t in TASKS for text in [json.dumps(t, sort_keys=True, separators=(",", ":"))]))
    badge, status_text = HutterDesk.badge, HutterDesk.status_text
    verdict = SchemeDesk.verdict

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        with open(os.path.join(e2e.WORKER, "public", "rounds", "hsinchu.txt"), encoding="ascii") as f:
            cls.sites = [tuple(map(int, line.split())) for line in f]
        # The start of the public script, the same with two stops swapped, and one trip for each site.
        out = subprocess.run(["node", os.path.join(cls.ROUNDS, "start.mjs"), "hsinchu", "2", "8"], stdout=subprocess.PIPE, check=True)
        cls.short = json.loads(out.stdout)
        cls.near = next(p for p in cls.swaps() if 0 < cls.metres(p) - cls.metres(cls.short) < 100)
        cls.long = {"bases": [1], "rounds": [[n + 1] for n in range(len(cls.sites))]}

    @classmethod
    def metres(cls, plan):
        """Counted here again, without the engine that the verifier uses."""
        def way(a, b):
            square = sum((p - q) ** 2 for p, q in zip(cls.sites[a - 1], cls.sites[b - 1]))
            root = math.isqrt(square)
            return root + (square - root * root > root)
        return sum(min(way(b, r[0]) + way(r[-1], b) for b in plan["bases"]) + sum(map(way, r, r[1:])) for r in plan["rounds"])

    @classmethod
    def swaps(cls):
        for r, stops in enumerate(cls.short["rounds"]):
            for i in range(len(stops) - 1):
                plan = json.loads(json.dumps(cls.short))
                plan["rounds"][r][i:i + 2] = stops[i + 1], stops[i]
                yield plan

    def upload_plan(self, handle, plan, task="rounds-test", **extra):
        body = plan if isinstance(plan, bytes) else json.dumps(plan).encode()
        return SchemeDesk.upload_scheme(self, handle, body, task, **extra)

    def send(self, handle, plan, **kw):
        status, r = self.upload_plan(handle, plan, **kw)
        self.assertEqual(status, 202, r)
        return r["entry_id"]

    def cause(self):
        status, r = self.call("GET", "/api/cause?slug=vans")
        self.assertEqual((status, r["cause"]["kind"]), (200, "rounds"))
        return r

    def score(self, handle, entry_id):
        e = self.entry(handle, entry_id)
        return (e["status"], e["reason"], e.get("metres"), e.get("saved_metres"), e.get("rounds"))

    def test_a_from_upload_to_credit(self):
        long, near, short = map(self.metres, (self.long, self.near, self.short))
        first = self.send("alice", self.long, source_url=SOURCE, agent="Claude Code", model="m-1")
        second = self.send("carol", self.near)
        hidden = self.send("bob", self.short, agent="Hidden agent")  # shorter, but by less than 100 metres
        wrong = self.send("mallory", dict(self.short, rounds=self.short["rounds"][1:]))

        # A pending entry leaks nothing.
        before = self.cause()
        self.assertEqual(set(before["queue"][0]), {"handle", "github_id", "task_id", "created_at"})
        self.assertEqual((len(before["queue"]), before["entries"], before["leaderboard"]), (4, [], []))
        task = next(t for t in before["tasks"] if t["id"] == "rounds-test")
        self.assertEqual((task["best_metres"], task["best_entry_id"], task["pending"], task["max_stops"]), (2000000, None, 4, 8))
        self.assertNotIn("Claude Code", json.dumps(before))
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first)[0], 404)
        self.assertEqual(self.score("alice", first), ("pending", None, None, None, None))

        # A verdict has to describe this file, checked by this verifier.
        text, body = json.dumps(self.TASKS[0], sort_keys=True, separators=(",", ":")), json.dumps(self.long).encode()
        good = {"task_id": "rounds-test", "task_sha256": hashlib.sha256(text.encode()).hexdigest(), "metres": 9, "rounds": 1, "longest": 9,
                "plan_bytes": len(body), "plan_sha256": hashlib.sha256(body).hexdigest(), "verifier_version": "rounds/1"}
        for change in ({"verifier_version": "life/1"}, {"plan_sha256": "0" * 64}, {"plan_bytes": 1}, {"metres": 0}, {"metres": "9"}, {"metres": 9.5},
                       {"rounds": 0}, {"longest": 10}, {"longest": None}, {"task_id": "warmup-rounds-test"}, {"task_sha256": "0" * 64}):
            forged = json.dumps(dict(good, **change))
            self.assertEqual(self.verdict(entry_id=first, verdict="exact", result_json=forged,
                                          state_hash=hashlib.sha256(forged.encode()).hexdigest()), (422, "bad_result"), change)

        self.judge()
        self.assertEqual(self.score("alice", first), ("verified", None, long, 2000000 - long, 77))
        self.assertEqual(self.score("carol", second), ("verified", None, near, long - near, len(self.near["rounds"])))
        self.assertEqual(self.score("bob", hidden)[:3], ("superseded", None, short))
        self.assertEqual(self.score("mallory", wrong)[:3], ("rejected", "site_missing", None))
        self.assertEqual(self.entry("alice", first)["credit_bytes"], 0)
        self.assertIn("at most", self.entry("carol", second)["next"])

        after = self.cause()
        # The picture of a task's best: every accepted entry of a main task, oldest first, with the number it draws.
        self.assertEqual([h["entry_id"] for h in after["history"]],
                         sorted(e["entry_id"] for e in after["entries"] if e["status"] == "verified"))
        self.assertTrue(all(h["metres"] and h["handle"] and h["judged_at"] for h in after["history"]))
        task = next(t for t in after["tasks"] if t["id"] == "rounds-test")
        self.assertEqual((task["best_metres"], task["best_entry_id"], task["pending"], task["solvers"]), (near, second, 0, 2))
        saved = [r["saved_metres"] for r in after["leaderboard"]]
        self.assertEqual(saved, sorted(saved, reverse=True))
        self.assertEqual({r["handle"]: r["saved_metres"] for r in after["leaderboard"]}, {"alice": 2000000 - long, "carol": long - near})
        self.assertNotIn("Hidden agent", json.dumps(after))
        entries = {e["entry_id"]: e for e in after["entries"]}
        for i in (hidden, wrong):
            self.assertEqual({v for k, v in entries[i].items() if k in (
                "metres", "saved_metres", "rounds", "longest", "plan_sha256", "source_url", "state_hash")}, {None})
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % i)[0], 404)
            self.assertEqual(self.page("/entry/%d" % i)[0], 404)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % second)[0], 200)

        # Bytes and metres stay apart, also for an account that has both.
        bundle = self.accept("alice", self.decoder, b"A" * 500)
        self.judge()
        saved = 2 * (1000 - len(self.decoder) - 500)
        hutter = self.call("GET", "/api/hutter")[1]
        self.assertEqual([(r["handle"], r["credit_bytes"], r["verified_entries"]) for r in hutter["leaderboard"]], [("alice", saved, 1)])
        self.assertEqual(self.badge(1), "Nullcline: 1 record \u00b7 %d bytes saved" % saved)
        carol = e2e.HANDLES.index("carol") + 1
        self.assertEqual(self.badge(carol), "Nullcline: 1 service plan \u00b7 {:,} metres saved".format(long - near))
        # The front page: start minus best of the task. Bob's plan was shorter, but it was not accepted.
        self.assertEqual(self.saved_totals(), (saved, 0, 2000000 - near))
        page = self.page("/u/1")[2]
        for text in ("In total they save %d bytes" % saved, "In total they save {:,} metres".format(2000000 - long), 'href="/entry/%d"' % first):
            self.assertIn(text, page)
        self.assertNotIn("byte", self.page("/u/%d" % carol)[2].split("<main", 1)[1])

        page = self.page("/entry/%d" % first)[2]
        for text in ("{:,} metres shorter".format(2000000 - long), "from 2,000,000 to {:,} metres".format(long), "77 rounds of at most 8 stops", SOURCE, "MIT",
                     "Claude Code, m-1 (self-reported)", 'Improved on since by <a href="/entry/%d">' % second, "causes/rounds/verify.mjs"):
            self.assertIn(text, page)
        page = self.page("/entry/%d" % second)[2]
        for text in ("Shortest on Nullcline so far", "at most {:,} metres".format(near - 100)):
            self.assertIn(text, page)

    def test_b_bad_uploads(self):
        for (status, error), body, kw in (
                ((400, "bad_request"), b"{}", dict(decoder_bytes=1)),
                ((422, "plan_too_large"), b" " * (256 * 2 ** 10 + 1), {}),
                ((422, "plan_too_large"), b" " * (16 * 2 ** 10 + 1), dict(task="warmup-rounds-test")),
                ((400, "bad_idea"), b"{}", dict(idea=1))):
            got = self.upload_plan("zoe", body, **kw)
            self.assertEqual((got[0], got[1].get("error")), (status, error), kw)

    def test_c_warmups_are_personal_and_private(self):
        ids = [self.send(who, self.short, task="warmup-rounds-test") for who in ("erin", "frank")]
        worse = self.send("grace", self.long, task="warmup-rounds-test")
        self.judge()
        for who, i in zip(("erin", "frank"), ids):
            self.assertEqual(self.score(who, i), ("verified", None, self.metres(self.short), 0, len(self.short["rounds"])))
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % i)[0], 404)
            self.assertEqual(self.page("/entry/%d" % i)[0], 404)
        self.assertEqual(self.score("grace", worse)[0], "superseded")
        cause = self.cause()
        self.assertFalse({*ids, worse} & {e["entry_id"] for e in cause["entries"]})
        self.assertIn({"handle": "erin", "github_id": e2e.HANDLES.index("erin") + 1, "saved_metres": 0, "verified_entries": 0, "warmups": 1}, cause["leaderboard"])

    def test_d_submit_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, creds = os.path.join(tmp, "plan.json"), os.path.join(tmp, "credentials.json")
            with open(creds, "w", encoding="utf-8") as f:
                json.dump({self.base: e2e.token_for("dan")}, f)

            def submit(plan, task, *extra):
                with open(path, "w", encoding="utf-8") as f:
                    json.dump(plan, f)
                r = subprocess.run([sys.executable, SUBMIT, "--desk", self.base, "--wait", "0", "--cause", "vans", "--task", task, *self.method_args("dan", task),
                                    *(extra or ("--plan", path))], timeout=100, env=dict(os.environ, NULLCLINE_CREDENTIALS=creds),
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                return r.returncode, r.stdout.decode("utf-8", "replace")
            code, out = submit(self.short, "warmup-rounds-test")
            self.assertEqual(code, 0, out)
            text = "%d metres in %d rounds" % (self.metres(self.short), len(self.short["rounds"]))
            self.assertIn("Verified here: " + text, out)
            entry = int(re.search(r"entry (\d+)", out).group(1))
            self.judge()
            self.assertIn("Measured: " + text, self.status_text("dan", entry))
            for plan, task, extra, text in (
                    ({}, "rounds-test", (), "bad_plan"),
                    (self.short, "rounds-test", (), "not at least 100 shorter than the best plan"),
                    (self.short, "rounds-test", ("--pattern", path), "takes --plan"),
                    (self.short, "rounds-test", ("--plan", path, "--scheme", path), "go alone")):
                code, out = submit(plan, task, *extra)
                self.assertNotEqual(code, 0)
                self.assertIn(text, out)


class BestknownDesk(HutterBase, unittest.TestCase):
    # The 14 planes of the affine space of 8 points cover every 3 points; the 24 roots of D4 touch one sphere.
    PLANES = [[x + 1 for x in range(8) if bin(x & a).count("1") % 2 == c] for a in range(1, 8) for c in (0, 1)]
    FANO = [[1, 2, 3], [1, 4, 5], [1, 6, 7], [2, 4, 6], [2, 5, 7], [3, 4, 7], [3, 5, 6]]
    D4 = [[(a if k == i else b if k == j else 0) for k in range(4)]
          for i in range(4) for j in range(i + 1, 4) for a in (1, -1) for b in (1, -1)]
    TASKS = [dict(id=i, problem=problem, params=params, goal=goal, baseline=n, source="https://example.com/", as_of="2026-12-25")
             for i, problem, params, goal, n in (("cover-test", "covering", [8, 4, 3], "min", 16), ("kiss-test", "kissing", [4], "max", 20),
                                                 ("warmup-cover-test", "covering", [7, 3, 2], "min", 7))]
    extra_sql = (HutterBase.extra_sql + "INSERT INTO causes VALUES ('tables', 'T', 'S', 'h', 'P', 'MIT', NULL, NULL);\n"
                 + "".join("INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 0, 1);\nINSERT INTO bestknown_tasks VALUES ('%s', %d, %d, '%s');\n"
                           "INSERT INTO cause_tasks VALUES ('%s', 'tables');\n" % (
                               t["id"], text, hashlib.sha256(text.encode()).hexdigest(), t["id"], t["baseline"],
                               1 if t["goal"] == "min" else -1, "block" if t["problem"] == "covering" else "point", t["id"])
                           for t in TASKS for text in [json.dumps(t, sort_keys=True, separators=(",", ":"))]))
    badge, status_text = HutterDesk.badge, HutterDesk.status_text
    verdict = SchemeDesk.verdict

    def upload_answer(self, handle, answer, task="cover-test", **extra):
        body = answer if isinstance(answer, bytes) else json.dumps(answer).encode()
        return SchemeDesk.upload_scheme(self, handle, body, task, **extra)

    def send(self, handle, answer, **kw):
        status, r = self.upload_answer(handle, answer, **kw)
        self.assertEqual(status, 202, r)
        return r["entry_id"]

    def cause(self):
        status, r = self.call("GET", "/api/cause?slug=tables")
        self.assertEqual((status, r["cause"]["kind"]), (200, "bestknown"))
        return r

    def score(self, handle, entry_id):
        e = self.entry(handle, entry_id)
        return (e["status"], e["reason"], e.get("score"), e.get("saved_score"), e.get("unit"))

    def test_a_from_upload_to_credit(self):
        fifteen = {"blocks": self.PLANES + [[1, 2, 3, 5]]}
        body = json.dumps(fifteen).encode()
        first = self.send("alice", fifteen, source_url=SOURCE, agent="Claude Code", model="m-1")
        tie = self.send("bob", {"blocks": self.PLANES + [[1, 2, 3, 6]]}, agent="Hidden agent")
        fewer = self.send("carol", {"blocks": self.PLANES})
        wrong = self.send("mallory", {"blocks": self.PLANES[1:]})
        broken = self.send("dan", b'{"blocks": [')
        self.assertEqual(self.upload_answer("zoe", fifteen)[1]["error"], "duplicate")

        # A pending entry leaks nothing.
        before = self.cause()
        self.assertEqual(set(before["queue"][0]), {"handle", "github_id", "task_id", "created_at"})
        self.assertEqual((len(before["queue"]), before["entries"], before["leaderboard"]), (5, [], []))
        task = next(t for t in before["tasks"] if t["id"] == "cover-test")
        self.assertEqual((task["best_score"], task["best_entry_id"], task["pending"], task["solvers"], task["unit"], task["goal"]),
                         (16, None, 5, 0, "block", "min"))
        shown = json.dumps([before, self.call("GET", "/api/hutter")[1]])
        for text in ("Claude Code", SOURCE, hashlib.sha256(body).hexdigest()):
            self.assertNotIn(text, shown)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first)[0], 404)
        self.assertEqual(self.page("/entry/%d" % first)[0], 404)
        self.assertEqual(self.score("alice", first), ("pending", None, None, None, None))

        # A verdict has to describe this file, checked by this verifier.
        text = json.dumps(self.TASKS[0], sort_keys=True, separators=(",", ":"))
        good = {"task_id": "cover-test", "task_sha256": hashlib.sha256(text.encode()).hexdigest(), "score": 3,
                "answer_bytes": len(body), "answer_sha256": hashlib.sha256(body).hexdigest(), "verifier_version": "bestknown/1"}
        for change in ({"verifier_version": "life/1"}, {"answer_sha256": "0" * 64}, {"answer_bytes": 1}, {"score": 0}, {"score": "3"},
                       {"score": 2.5}, {"score": -3}, {"score": 10 ** 10}, {"task_id": "kiss-test"}, {"task_sha256": "0" * 64}):
            forged = json.dumps(dict(good, **change))
            self.assertEqual(self.verdict(entry_id=first, verdict="exact", result_json=forged,
                                          state_hash=hashlib.sha256(forged.encode()).hexdigest()), (422, "bad_result"), change)

        self.judge()
        self.assertEqual(self.score("alice", first), ("verified", None, 15, 1, "block"))
        self.assertEqual(self.score("bob", tie), ("superseded", None, 15, 0, "block"))
        self.assertEqual(self.score("carol", fewer), ("verified", None, 14, 1, "block"))
        self.assertEqual(self.score("mallory", wrong)[:3], ("rejected", "uncovered", None))
        self.assertEqual(self.score("dan", broken)[:2], ("rejected", "bad_json"))
        self.assertEqual(self.entry("alice", first)["credit_bytes"], 0)

        after = self.cause()
        self.assertEqual([h["entry_id"] for h in after["history"]],
                         sorted(e["entry_id"] for e in after["entries"] if e["status"] == "verified"))
        self.assertTrue(all(h["score"] and h["handle"] and h["judged_at"] for h in after["history"]))
        task = next(t for t in after["tasks"] if t["id"] == "cover-test")
        self.assertEqual((task["best_score"], task["best_entry_id"], task["pending"], task["solvers"]), (14, fewer, 0, 2))
        self.assertEqual(after["leaderboard"], [
            {"handle": "alice", "saved_score": 1, "verified_entries": 1, "warmups": 0},
            {"handle": "carol", "saved_score": 1, "verified_entries": 1, "warmups": 0}])
        entries = {e["entry_id"]: e for e in after["entries"]}
        self.assertEqual([entries[first][k] for k in ("score", "saved_score", "unit", "agent")], [15, 1, "block", "Claude Code"])
        self.assertNotIn("Hidden agent", json.dumps(after))
        for hidden in (tie, wrong, broken):
            self.assertEqual({v for k, v in entries[hidden].items() if k in (
                "score", "saved_score", "answer_sha256", "source_url", "state_hash")}, {None})
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % hidden)[0], 404)
            self.assertEqual(self.page("/entry/%d" % hidden)[0], 404)
        self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % first), (200, body))

        # Bytes and scores stay apart, also for an account that has both.
        bundle = self.accept("alice", self.decoder, b"A" * 500)
        self.judge()
        saved = 2 * (1000 - len(self.decoder) - 500)
        hutter = self.call("GET", "/api/hutter")[1]
        self.assertEqual([e["entry_id"] for e in hutter["entries"]], [bundle])
        self.assertEqual([(r["handle"], r["credit_bytes"], r["verified_entries"]) for r in hutter["leaderboard"]], [("alice", saved, 1)])
        self.assertEqual(self.badge(1), "Nullcline: 1 record \u00b7 %d bytes saved" % saved)
        carol = e2e.HANDLES.index("carol") + 1
        self.assertEqual(self.badge(carol), "Nullcline: 1 answer past a published table")
        page = self.page("/u/1")[2]
        for text in ("In total they save %d bytes" % saved, "Answers past a published table", 'href="/entry/%d"' % first, 'href="/entry/%d"' % bundle,
                     '<td class="num">16</td><td class="num">15 blocks</td>'):
            self.assertIn(text, page)
        self.assertNotIn("byte", self.page("/u/%d" % carol)[2].split("<main", 1)[1])

        page = self.page("/entry/%d" % first)[2]
        for text in ("1 block fewer", "from 16 to 15 blocks", "listed 16 on 2026-12-25", 'href="https://example.com/"', SOURCE, "MIT",
                     "sending it to the keeper of the table is up to its author", "Claude Code, m-1 (self-reported)",
                     'Improved on since by <a href="/entry/%d">' % fewer, "causes/bestknown/verify.mjs --task causes/bestknown/tasks/cover-test.json --answer answer.json",
                     self.entry("alice", first)["state_hash"]):
            self.assertIn(text, page)
        self.assertNotIn("world record", page.lower())
        self.assertIn("Best on Nullcline so far", self.page("/entry/%d" % fewer)[2])
        self.assertEqual(self.entry("carol", fewer)["next"], "at most 13 blocks")

    def test_b_more_is_better_where_the_task_says_so(self):
        some = self.send("erin", {"points": self.D4[:22]}, task="kiss-test")
        fewer = self.send("frank", {"points": self.D4[:21]}, task="kiss-test")
        same = self.send("grace", {"points": self.D4[2:]}, task="kiss-test")
        most = self.send("greedy", {"points": [[str(x * 10 ** 30) for x in p] for p in self.D4]}, task="kiss-test")
        close = self.send("zoe", {"points": self.D4 + [[1, 0, 0, 0]]}, task="kiss-test")
        low = self.send("mallory", {"points": self.D4[:20]}, task="kiss-test")
        self.judge()
        self.assertEqual(self.score("erin", some), ("verified", None, 22, 2, "point"))
        self.assertEqual(self.score("frank", fewer), ("superseded", None, 21, 0, "point"))
        self.assertEqual(self.score("grace", same), ("superseded", None, 22, 0, "point"))
        self.assertEqual(self.score("greedy", most), ("verified", None, 24, 2, "point"))
        self.assertEqual(self.score("zoe", close)[:2], ("rejected", "too_close"))
        self.assertEqual(self.score("mallory", low), ("superseded", None, 20, 0, "point"))
        cause = self.cause()
        task = next(t for t in cause["tasks"] if t["id"] == "kiss-test")
        self.assertEqual((task["best_score"], task["best_entry_id"], task["solvers"], task["goal"]), (24, most, 2, "max"))
        self.assertEqual([h["score"] for h in cause["history"] if h["task_id"] == "kiss-test"], [22, 24])
        page = self.page("/entry/%d" % some)[2]
        for text in ("2 points more", "from 20 to 22 points", "more is better", 'Improved on since by <a href="/entry/%d">' % most):
            self.assertIn(text, page)
        self.assertEqual(self.entry("greedy", most)["next"], "at least 25 points")

    def test_c_bad_uploads(self):
        answer = json.dumps({"blocks": self.FANO}).encode()
        for (status, error), body, kw in (
                ((400, "bad_request"), answer, dict(decoder_bytes=1)),
                ((422, "answer_too_large"), b" " * (2 ** 20 + 1), {}),
                ((422, "answer_too_large"), b" " * (16 * 2 ** 10 + 1), dict(task="warmup-cover-test")),
                ((400, "bad_source_url"), answer, dict(source_url="http://example.com")),
                ((400, "bad_idea"), answer, dict(idea=1))):
            got = self.upload_answer("zoe", body, **kw)
            self.assertEqual((got[0], got[1].get("error")), (status, error), kw)

    def test_d_warmups_are_personal_and_private(self):
        ids = [self.send(who, {"blocks": blocks}, task="warmup-cover-test")
               for who, blocks in (("dan", self.FANO), ("bob", self.FANO[::-1]))]
        worse = self.send("mallory", {"blocks": self.FANO + [[1, 2, 4]]}, task="warmup-cover-test")
        self.judge()
        for who, i in zip(("dan", "bob"), ids):
            self.assertEqual(self.score(who, i), ("verified", None, 7, 0, "block"))
            self.assertEqual(self.raw("GET", "/api/hutter/bundle?entry=%d" % i)[0], 404)
            self.assertEqual(self.page("/entry/%d" % i)[0], 404)
        self.assertEqual(self.score("mallory", worse)[0], "superseded")
        cause = self.cause()
        self.assertFalse({*ids, worse} & {e["entry_id"] for e in cause["entries"]})
        task = next(t for t in cause["tasks"] if t["warmup"])
        self.assertEqual((task["best_score"], task["best_entry_id"], task["solvers"]), (7, None, 2))
        self.assertIn({"handle": "dan", "saved_score": 0, "verified_entries": 0, "warmups": 1}, cause["leaderboard"])
        self.assertEqual([(w["handle"], w["first"], w["holds"]) for w in cause["warmups"]], [("bob", False, False), ("dan", True, True)])
        self.assertRegex(self.page("/u/@dan")[2], r'"/[a-z]+#tasks">warmup-cover-test</a></td><td>First to solve it, fewest so far</td>.*7 blocks</td>')
        self.assertEqual(self.badge(e2e.HANDLES.index("dan") + 1), "Nullcline: 1 warm-up solved")

    def test_e_submit_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, creds = os.path.join(tmp, "answer.json"), os.path.join(tmp, "credentials.json")
            with open(creds, "w", encoding="utf-8") as f:
                json.dump({self.base: e2e.token_for("greedy")}, f)

            def submit(answer, task, *extra):
                with open(path, "w", encoding="utf-8") as f:
                    json.dump(answer, f)
                r = subprocess.run([sys.executable, SUBMIT, "--desk", self.base, "--wait", "0", "--cause", "tables", "--task", task, *self.method_args("greedy", task),
                                    *(extra or ("--answer", path))], timeout=100, env=dict(os.environ, NULLCLINE_CREDENTIALS=creds),
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                return r.returncode, r.stdout.decode("utf-8", "replace")
            code, out = submit({"blocks": self.FANO}, "warmup-cover-test")
            self.assertEqual(code, 0, out)
            self.assertIn("Verified here: 7 blocks", out)
            entry = int(re.search(r"entry (\d+)", out).group(1))
            self.judge()
            self.assertIn("Measured: 7 blocks", self.status_text("greedy", entry))
            for answer, task, extra, text in (
                    ({"blocks": self.PLANES[1:]}, "cover-test", (), "uncovered"),
                    ({"points": self.D4[:20]}, "kiss-test", (), "no_gain"),
                    ({"blocks": self.FANO}, "cover-test", ("--scheme", path), "takes --answer"),
                    ({"blocks": self.FANO}, "cover-test", ("--answer", path, "--idea", "1"), "go alone")):
                code, out = submit(answer, task, *extra)
                self.assertNotEqual(code, 0)
                self.assertIn(text, out)


class RegisterDesk(HutterBase, unittest.TestCase):
    FORGET = json.dumps(dict(TASK, id="fixture-forget"), sort_keys=True, separators=(",", ":"))
    extra_sql = HutterBase.extra_sql + "INSERT INTO hutter_tasks VALUES ('fixture-forget', '%s', '%s', 1000, 2);\n" % (
        FORGET, hashlib.sha256(FORGET.encode()).hexdigest())

    """The chain of accepted entries, and cli/register.mjs, which checks it from outside."""
    def register(self):
        status, r = self.call("GET", "/api/register")
        self.assertEqual(status, 200, r)
        return r

    def check(self, *args):
        r = subprocess.run(["node", os.path.join(e2e.ROOT, "cli", "register.mjs"), "--desk", self.base, *args],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        return r.returncode, r.stdout.decode("utf-8", "replace")

    def test_a_chain_copy_and_repeated_verdicts(self):
        self.assertEqual(self.register(), {"head": None, "page_size": 500, "lines": []})
        self.assertIn("No line yet", self.page("/register")[2])
        self.assertEqual(self.check()[0], 0)
        first = self.accept("alice", self.decoder, b"A" * 200)
        self.accept("bob", self.decoder, b"B" * 180)  # rejected: wrong output
        self.accept("bob", self.decoder, b"A" * 200, task="warmup-fixture")
        self.judge()
        register = self.register()
        self.assertEqual([json.loads(x["line"])["entry_id"] for x in register["lines"]], [first])  # no warm-up, nothing refused

        with tempfile.TemporaryDirectory() as tmp:
            copy, task = os.path.join(tmp, "register.json"), os.path.join(tmp, "task.json")
            with open(task, "w", encoding="utf-8") as f:
                json.dump(TASK, f)
            self.assertEqual(self.check("--keep", copy)[0], 0)
            second = self.accept("carol", self.decoder, b"A" * 100)
            self.judge()
            register = self.register()
            prev = "0" * 64
            for n, (entry, size) in enumerate(((first, 200), (second, 100)), 1):
                line = json.loads(register["lines"][n - 1]["line"])
                self.assertEqual((line["n"], line["prev"], line["entry_id"], line["task_id"], line["decoder_bytes"]),
                                 (n, prev, entry, "fixture-fill", len(self.decoder)))
                github_id = e2e.HANDLES.index("alice" if n == 1 else "carol") + 1
                self.assertNotIn("github_id", line)
                self.assertEqual(register["lines"][n - 1]["github_id"], github_id)
                key = register["lines"][n - 1]["key"]
                self.assertRegex(key, "^[0-9a-f]{64}$")
                self.assertEqual(line["sender"], hashlib.sha256(("%s:%d" % (key, github_id)).encode()).hexdigest())
                self.assertEqual(line["bundle_sha256"], hashlib.sha256(self.decoder + b"A" * size).hexdigest())
                self.assertEqual(line["task_sha256"], hashlib.sha256(TASKS[0][1].encode()).hexdigest())
                prev = hashlib.sha256(register["lines"][n - 1]["line"].encode()).hexdigest()
                self.assertEqual(register["lines"][n - 1]["hash"], prev)
            self.assertEqual(register["head"], {"n": 2, "hash": prev})

            code, out = self.check("--keep", copy)
            self.assertEqual(code, 0, out)
            self.assertIn("All 1 line(s) of your copy are unchanged, 1 new.", out)
            code, out = self.check("--all", "--task", task)
            self.assertEqual((code, out.count("the same result here")), (0, 2), out)

            page = self.page("/entry/%d" % second)[2]
            self.assertIn('<a href="/register">Line 2</a>, <code>%s</code>' % prev, page)
            self.assertIn("@misc{nullcline-entry-%d," % second, page)
            self.assertIn("carol (GitHub)", page)
            status, _, page = self.page("/register")
            self.assertEqual(status, 200)
            self.assertIn(prev, page)
            self.assertIn("--entry %d<" % second, page)

            # Whoever rewrites the past can make a chain that fits, but not one that fits an older copy.
            lines = [json.loads(x["line"]) for x in register["lines"]]
            lines[0]["judged_at"], sql, prev = 1, [], "0" * 64
            for line in lines:
                line["prev"] = prev
                text = json.dumps(line, separators=(",", ":"))
                prev = hashlib.sha256(text.encode()).hexdigest()
                sql.append("UPDATE register SET line = '%s', hash = '%s' WHERE n = %d;" % (text, prev, line["n"]))
            self.sql(sql[0])
            code, out = self.check()
            self.assertEqual(code, 1, out)
            self.assertIn("line 2 does not follow", out)
            self.sql(sql[1])
            self.assertEqual(self.check()[0], 0)
            code, out = self.check("--keep", copy)
            self.assertEqual(code, 1, out)
            self.assertIn("line 1 is not the one in your copy", out)
            with open(copy, encoding="utf-8") as f:
                self.assertEqual(json.load(f)["lines"], [{k: x[k] for k in ("line", "hash")} for x in register["lines"]])  # the evidence is still there

    def test_c_an_account_can_be_taken_out(self):
        entry = self.accept("erin", self.decoder, b"A", task="fixture-forget", source="https://github.com/erin/secret")
        self.accept("erin", self.decoder, b"A" * 9, task="warmup-fixture")
        self.judge()
        number = e2e.HANDLES.index("erin") + 1
        lines = self.register()["lines"]
        self.assertEqual(lines[-1]["github_id"], number)
        self.assertIn("@erin", self.page("/entry/%d" % entry)[2])
        r = subprocess.run(["node", os.path.join(e2e.WORKER, "forget_account.mjs"), str(number)], stdout=subprocess.PIPE, check=True)
        self.sql(" ".join(r.stdout.decode().split()))  # one line: on Windows, wrangler.cmd stops at a line end
        after = self.register()["lines"]
        self.assertEqual([(x["line"], x["hash"]) for x in after], [(x["line"], x["hash"]) for x in lines])
        self.assertEqual((after[-1]["key"], after[-1]["github_id"]), (None, None))
        code, out = self.check()
        self.assertEqual(code, 0, out)
        self.assertIn("1 line(s) no longer say who sent", out)
        status, _, page = self.page("/entry/%d" % entry)
        self.assertEqual(status, 200)
        self.assertIn("a removed account", page)
        for text in (page, json.dumps(self.call("GET", "/api/hutter")[1]), json.dumps(self.call("GET", "/api/reports?cause=hutter")[1]), self.page("/register")[2]):
            self.assertNotIn("erin", text)
        self.assertEqual(self.page("/u/%d" % number)[0], 404)
        self.assertEqual(self.call("GET", "/auth/me", token=e2e.token_for("erin"))[0], 401)

    def test_d_the_script_knows_every_table_with_an_account(self):
        with open(os.path.join(e2e.WORKER, "schema.sql"), encoding="utf-8") as f:
            db = sqlite3.connect(":memory:")
            self.addCleanup(db.close)
            db.executescript(f.read())
        with open(os.path.join(e2e.WORKER, "forget_account.mjs"), encoding="utf-8") as f:
            script = f.read()
        for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
            if any(c[1] in ("github_id", "discovered_by") for c in db.execute("PRAGMA table_info(%s)" % table)):
                self.assertRegex(script, r"\b%s\b" % table)

    def test_b_what_a_verdict_missed_is_added_later(self):
        before = self.register()["head"]["n"]
        self.sql("ALTER TABLE register RENAME TO away")
        entry = self.accept("dan", self.decoder, b"A" * 20)
        self.judge()
        self.assertEqual(self.entry("dan", entry)["status"], "verified")  # the verdict does not depend on the register
        self.sql("ALTER TABLE away RENAME TO register")
        with urllib.request.urlopen(self.base + "/__scheduled?cron=" + urllib.parse.quote("*/10 * * * *"), timeout=60):
            pass
        self.assertEqual(self.register()["head"]["n"], before + 1)
        for start in ("0", "2", "x"):
            self.assertEqual(self.raw("GET", "/api/register?from=" + start)[0], 400)


class Site(unittest.TestCase):
    def test_placeholder_rows_match_the_records(self):
        """A different number would move the page when site.json arrives."""
        with open(os.path.join(e2e.WORKER, "public", "hutter.html"), encoding="utf-8") as f:
            rows = f.read().count('class="row skeleton"')
        self.assertEqual(rows, len(json.loads(self.read("site.json"))["records"]))

    def test_pictures_come_right_after_the_title(self):
        for name in ("life", "rounds"):
            with open(os.path.join(e2e.WORKER, "public", f"{name}.html"), encoding="utf-8") as f:
                html = f.read()
            marks = [html.index(m) for m in ("<h1>", 'id="picture"', 'class="lead"', 'id="join"')]
            self.assertEqual(marks, sorted(marks), name)
            self.assertEqual(html.count('id="picture"'), 1, name)

    PUBLIC = os.path.join(e2e.WORKER, "public", "hutter")

    def read(self, name):
        with open(os.path.join(self.PUBLIC, name), encoding="utf-8") as f:
            return f.read()

    def test_every_page_has_the_shared_header_and_agent_card(self):
        public = os.path.dirname(self.PUBLIC)
        headers = {}
        with open(os.path.join(e2e.WORKER, "src", "records.js"), encoding="utf-8") as f:
            records = f.read()
        headers["records.js"] = records[records.index("<header>"):records.index("</header>")]
        for name in (n for n in os.listdir(public) if n.endswith(".html")):
            with open(os.path.join(public, name), encoding="utf-8") as f:
                html = f.read()
            header = html[html.index("<header>"):html.index("</header>")]
            self.assertIn('aria-label="Nullcline home"', header, name)
            self.assertIn('<a href="/#causes"', header, name)
            headers[name] = re.sub(r' aria-current="\w+"', "", header)
            path = "/" + name[:-len(".html")]
            for link in ("/hutter", "/fmm", "/sim", "/trail"):
                self.assertIn('<a href="%s"' % link, header, name)
            if '<a href="%s"' % path in header:
                self.assertIn('<a href="%s" aria-current="page"' % path, header)
            if "/api/reports?cause=" in html:  # a list of reports leads to the map of all of them
                self.assertIn('<a href="/trail">The trail</a>', html, name)
            if name == "index.html":
                self.assertIn('id="causes"', html)
                continue
            if name == "privacy.html":  # no cause, so it has no card and no place in the menu
                continue
            self.assertEqual(header.count("aria-current="), 1, name)
            if name in ("how-many-founders.html", "fly-brain.html", "nullcline.html", "hutter-prize-record.html", "rounds-homework.html"):  # articles: they have no state of their own and no guide for an agent
                continue
            self.assertIn('<p class="badge" id="state">', html, name)
            # common.js builds the card from this address, so the guide has to exist.
            guide = re.search(r'id="agent" data-guide="https://nullcline\.taiwancapex\.com/([\w/-]+\.txt)"', html)
            self.assertIsNotNone(guide, name)
            self.assertTrue(os.path.exists(os.path.join(public, guide.group(1))), guide.group(1))
        self.assertEqual(len(set(headers.values())), 1, headers)

    def test_homework_files_agree(self):
        """/rounds-homework: the archive holds the files next to it, the grader adds up like the engine, and nothing is out of date."""
        folder = os.path.join(e2e.WORKER, "public", "rounds-homework")
        causes = os.path.join(e2e.ROOT, "causes", "rounds")

        def read(name):
            with open(os.path.join(folder, name), "rb") as f:
                return f.read().replace(b"\r\n", b"\n")
        with zipfile.ZipFile(os.path.join(folder, "taiwan-service-rounds.zip")) as z:
            self.assertEqual(len(z.namelist()), 5)
            for name in z.namelist():
                self.assertEqual(z.read(name), read(name.split("/")[1]), name)
        page = os.path.join(e2e.WORKER, "public", "rounds-homework.html")
        with open(page, encoding="utf-8") as f:
            html = f.read()
        kb = round(os.path.getsize(os.path.join(folder, "taiwan-service-rounds.zip")) / 1000)
        self.assertIn(f"ZIP，{kb} KB", html)
        for link in re.findall(r'href="/rounds-homework/([^"]+)"', html):
            self.assertTrue(os.path.exists(os.path.join(folder, link)), link)
        spec = importlib.util.spec_from_file_location("grade", os.path.join(folder, "grade.py"))
        grade = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(grade)
        instances = grade.load()
        self.assertEqual(grade.grade(os.path.join(folder, "sample.csv"), instances)[1], 100)
        jobs, own = [], []
        for key, sites, bases, stops, baseline in instances:
            self.assertIn(f"{baseline:,}</td></tr>", html)
            for seed in range(5):
                r = random.Random(seed)
                order, rounds = r.sample(range(1, len(sites) + 1), len(sites)), []
                while order:
                    k = r.randint(1, stops)
                    rounds.append(order[:k])
                    order = order[k:]
                homes = r.sample(range(1, len(sites) + 1), bases)
                text = " ".join(map(str, homes)) + "|" + ";".join(" ".join(map(str, x)) for x in rounds)
                own.append(grade.measure(text, sites, bases, stops))
                jobs.append([{"bases": homes, "rounds": rounds}, sites, {"bases": bases, "max_stops": stops}])
        code = ("import { measure } from './worker/public/rounds/engine.js'; let t = ''; for await (const c of process.stdin) t += c;"
                "console.log(JSON.stringify(JSON.parse(t).map(([p, s, l]) => measure(p, s, l).metres)))")
        out = subprocess.run(["node", "--input-type=module", "-e", code], input=json.dumps(jobs).encode(), cwd=e2e.ROOT, stdout=subprocess.PIPE, timeout=60)
        self.assertEqual(json.loads(out.stdout), own)
        with tempfile.TemporaryDirectory() as tmp:
            bad = os.path.join(tmp, "a.csv")
            for text in ("", "id,plan\n", "id,plan\n1\n", "id,plan\n1,1|1 1\n"):
                with open(bad, "w", encoding="utf-8") as f:
                    f.write(text)
                self.assertIsNone(grade.grade(bad, instances)[1])
        before = {n: read(n) for n in ("instances.csv", "sites.csv", "sample.csv", "../rounds-homework.html")}
        subprocess.run(["node", os.path.join(causes, "homework.mjs")], check=True, timeout=60)
        self.assertEqual({n: read(n) for n in before}, before)

    def test_a_phone_keeps_the_link_to_all_causes(self):
        """The narrow header has room for four links. A visitor on the page of one cause has no other way to the list."""
        with open(os.path.join(os.path.dirname(self.PUBLIC), "style.css"), encoding="utf-8") as f:
            hidden = re.findall(r"^[^\n{]*header nav[^{\n]*(?=\{ display: none; \})", f.read(), re.M)
        self.assertEqual([h.strip() for h in hidden], ['header nav a[href="/fmm"]'])

    def test_front_page_has_every_element_its_script_fills(self):
        public = os.path.dirname(self.PUBLIC)
        with open(os.path.join(public, "home.js"), encoding="utf-8") as f:
            wanted = set(re.findall(r'\$\("([\w-]+)"', f.read()))
        with open(os.path.join(public, "index.html"), encoding="utf-8") as f:
            html = f.read()
        self.assertEqual(wanted - set(re.findall(r' id="([\w-]+)"', html)), set())
        self.assertIn("<summary>What is counted?</summary>", html)
        # Every hosted cause has a badge that home.js can find.
        hosted = re.findall(r'data-to-beat="([\w-]+)"', html)
        self.assertGreater(len(hosted), 0)
        self.assertEqual(re.findall(r'data-state="([\w-]+)"', html), hosted)
        # home.js reads the name of a cause from its card.
        cards = html[html.index('id="causes"'):]
        for slug in ["hutter", *hosted]:
            self.assertRegex(cards, r'<h2><a href="/%s">[^<]+</a></h2>' % slug)
        # Every card has its picture, and only cards of hosted causes may cut their text: the others end with "not a forecast".
        self.assertEqual(html.count('<svg class="shot"'), html.count('<article class="card"'))
        with open(os.path.join(public, "style.css"), encoding="utf-8") as f:
            clamped = [line for line in f.read().split("\n") if "line-clamp" in line and ".card" in line]
        self.assertTrue(clamped and all(":has([data-to-beat]) h2 + p" in line for line in clamped), clamped)
        # Both ways in lead somewhere: to pages that need no account, and to the card with the command.
        self.assertLess(html.index('id="flow"'), html.index('id="play"'))
        for link in ("/world", "/old-blue", "/life#ship", "#start"):
            self.assertIn('href="%s"' % link, html[html.index('id="play"'):html.index('id="start"')])
        with open(os.path.join(public, "life.html"), encoding="utf-8") as f:
            self.assertIn('id="ship"', f.read())

    def test_cause_pages_have_every_element_their_script_fills(self):
        public = os.path.dirname(self.PUBLIC)
        with open(os.path.join(public, "cause.js"), encoding="utf-8") as f:
            wanted = set(re.findall(r'\$\("([\w-]+)"', f.read()))
        self.assertIn("kpi-judge", wanted)
        with open(os.path.join(public, "lab.js"), encoding="utf-8") as f:
            lab = set(re.findall(r'getElementById\("([\w-]+)"\)', f.read()))
        self.assertIn("track-board", lab)
        with open(os.path.join(public, "hutter.html"), encoding="utf-8") as f:
            self.assertEqual(lab - set(re.findall(r' id="([\w-]+)"', f.read())), set())
        wanted |= lab
        for name in ("fmm.html", "climate.html", "life.html", "rounds.html"):
            with open(os.path.join(public, name), encoding="utf-8") as f:
                self.assertEqual(wanted - set(re.findall(r' id="([\w-]+)"', f.read())), set(), name)

    def test_pages_preload_the_modules_they_import(self):
        """A module that is missing here is found only after the one that imports it has arrived."""
        public = os.path.dirname(self.PUBLIC)

        def imports(path):
            with open(os.path.join(public, *path.strip("/").split("/")), encoding="utf-8") as f:
                found = re.findall(r'^(?:import|\}) .*?from "(.+?)";$', f.read(), re.M)
            return {urllib.parse.urljoin(path, name) for name in found}
        for name in (n for n in os.listdir(public) if n.endswith(".html")):
            with open(os.path.join(public, name), encoding="utf-8") as f:
                html = f.read()
            entries = set(re.findall(r'<script src="(.+?)" type="module">', html))
            extra = {"climate.html": {"/climate/bits.js"}, "life.html": {"/life/app.js"}, "rounds.html": {"/rounds/app.js"}}.get(name, set())
            todo, needed = list(entries | extra), set(extra)
            while todo:
                new = imports(todo.pop()) - needed
                needed |= new
                todo += new
            preloaded = re.findall(r'<link rel="modulepreload" href="(.+?)">', html)
            self.assertEqual(sorted(preloaded), sorted(needed - entries), name)

    def test_pages_with_a_next_move_have_its_line(self):
        for name in ("hutter.html", "sim.html", "fmm.html", "climate.html", "life.html", "rounds.html"):
            with open(os.path.join(os.path.dirname(self.PUBLIC), name), encoding="utf-8") as f:
                self.assertRegex(f.read(), r'<p class="next" id="next" data-link="#join"[^>]*><span class="wait">'
                                 r'|<p class="next lead-move" id="next" data-link="#run"[^>]*><strong>.+</strong><span>Loading .+</span><a class="button"', name)

    def test_dead_ends_name_a_github_login(self):
        site = json.loads(self.read("site.json"))
        for d in site["dead_ends"] + site["tried"]:
            self.assertLessEqual(set(d), {"title", "text", "source", "by", "by_id", "date"})
            if "by" in d:
                self.assertRegex(d["by"], r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")

    def test_join_is_either_closed_or_complete(self):
        site, join = json.loads(self.read("site.json")), self.read("join.txt")
        self.assertEqual(site["open"], "STATUS: NOT OPEN YET" not in join)
        self.assertNotIn("_REPO>", join)

    def test_page_and_join_know_every_warmup(self):
        tasks = os.path.join(e2e.ROOT, "causes", "hutter", "tasks")
        names = [n for n in os.listdir(tasks) if n.startswith("warmup-")]
        self.assertEqual(len(names), 4)
        for name in names:
            with open(os.path.join(tasks, name), encoding="utf-8") as f:
                task = json.load(f)
            self.assertIn('"%s"' % task["id"], self.read("app.js"))
            self.assertRegex(self.read("join.txt"),
                             r"%s +at most %s bytes" % (task["id"], "{:,}".format(task["baseline_bytes"] - 1)))

    def test_warmup_targets_match_their_tasks(self):
        with tempfile.TemporaryDirectory() as tmp:  # the script checks sizes and hashes itself
            subprocess.run(["node", os.path.join(e2e.ROOT, "causes", "hutter", "warmups.mjs"), tmp],
                           check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(len(os.listdir(tmp)), 2)

    def test_join_quotes_the_published_task(self):
        join = self.read("join.txt")
        path = os.path.join(e2e.ROOT, "causes", "hutter", "tasks", "hutter-weights-1.json")
        with open(path, encoding="utf-8") as f:
            task = json.load(f)
        self.assertIn("{:,}".format(task["target_bytes"]), join)
        self.assertIn('"total_bytes": %d' % task["baseline_bytes"], join)


class Overnight(unittest.TestCase):
    def run_clock(self, folder, *args):
        r = subprocess.run([sys.executable, os.path.join(e2e.ROOT, "cli", "overnight.py"), folder, "an idea", *args],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
        return r.returncode, r.stdout.decode()

    def test_rounds_and_time_run_out(self):
        with tempfile.TemporaryDirectory() as tmp:
            for n in range(1, 6):
                self.assertEqual(self.run_clock(tmp)[0], 0, n)
            for args in ((), ("--rounds", "9")):  # a later call cannot raise the limit
                code, out = self.run_clock(tmp, *args)
                self.assertEqual((code, out[:26]), (1, "STOP: the rounds are used "))
            folder = os.path.join(tmp, "second")
            self.assertEqual(self.run_clock(folder, "--minutes", "10")[1].strip(), "Round 1 of 5, 10 minutes left.")
            path = os.path.join(folder, "overnight.json")
            with open(path, encoding="utf-8") as f:
                run = json.load(f)
            run["started"] -= 600
            with open(path, "w", encoding="utf-8") as f:
                json.dump(run, f)
            self.assertIn("the time is used up", self.run_clock(folder)[1])
            self.assertEqual(self.run_clock(tmp, "--minutes", "0")[0], 2)


class FlipWalk(unittest.TestCase):
    """cli/fmm_flip.py: the same file on every computer, and a scheme that the verifier accepts."""

    def flip(self, *args):
        r = subprocess.run([sys.executable, os.path.join(e2e.ROOT, "cli", "fmm_flip.py"), *args],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)
        return r.returncode, r.stdout.decode()

    def measure(self, path):
        r = subprocess.run(["node", os.path.join(e2e.ROOT, "causes", "fmm", "verify.mjs"), "--ring", "ZT", "--scheme", path],
                           stdout=subprocess.PIPE, timeout=60)
        return json.loads(r.stdout)

    def test_walk_is_exact_and_the_same_everywhere(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "s.json")
            code, text = self.flip("--n", "2x2x2", "--steps", "20000", "--out", out)
            self.assertEqual(code, 0, text)
            self.assertEqual(json.loads(text), {"n": [2, 2, 2], "seed": 1, "steps": 20000, "moves": 714,
                                                "start_rank": 8, "best_rank": 7, "last_rank": 7})
            with open(out, "rb") as f:
                self.assertEqual(hashlib.sha256(f.read()).hexdigest(), "4c64282ed3bf9633e4deeb3b99e734aaa09fecc98c1747d6df51a1557526bdd3")
            found = self.measure(out)
            self.assertEqual((found["verdict"], found["rank"], found["n"]), ("valid", 7, [2, 2, 2]))
            # From a scheme instead of a format, and with another seed: still exact, never worse.
            again = os.path.join(tmp, "t.json")
            code, text = self.flip("--start", out, "--steps", "5000", "--seed", "9", "--out", again)
            self.assertEqual((code, json.loads(text)["start_rank"], json.loads(text)["best_rank"]), (0, 7, 7), text)
            self.assertEqual(self.measure(again)["rank"], 7)
            code, text = self.flip("--n", "2x3x4", "--steps", "30000", "--seed", "3", "--out", again)
            self.assertEqual(code, 0, text)
            found = self.measure(again)
            self.assertEqual((found["verdict"], found["rank"]), ("valid", json.loads(text)["best_rank"]))
            self.assertLessEqual(found["rank"], 24)

    def test_bad_input_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            out, start = os.path.join(tmp, "s.json"), os.path.join(tmp, "start.json")
            with open(start, "w", encoding="utf-8") as f:
                json.dump({"n": [1, 1, 1], "m": 1, "u": [[2]], "v": [[1]], "w": [[1]]}, f)
            for args in (("--n", "3x3"), ("--n", "0x2x2"), ("--n", "2x2x33"), ("--n", "2x2x2", "--steps", "0"),
                         ("--n", "2x2x2", "--seed", "-1"), ("--start", start), ("--start", os.path.join(tmp, "none.json"))):
                self.assertEqual(self.flip(*args, "--out", out)[0], 2, args)
            self.assertFalse(os.path.exists(out))


class HostedCause(e2e.DeskHarness, unittest.TestCase):
    extra_sql = "".join("INSERT INTO hutter_tasks VALUES ('%s', '%s', '%s', 1000, %d);\n" % (
        t["id"], text, hashlib.sha256(text.encode()).hexdigest(), t["copies"]) for t, text in TASKS) + (
        "INSERT INTO causes VALUES ('open', 'T', 'S', 'h', 'P', 'MIT', NULL, NULL);\n"
        "INSERT INTO causes VALUES ('over', 'T', 'S', 'h', 'P', 'MIT', NULL, 1);\n"
        "INSERT INTO cause_tasks VALUES ('fixture-fill', 'open');\n"
        "INSERT INTO cause_tasks VALUES ('warmup-fixture', 'over');\n")
    extra_vars = ("JUDGE_TOKEN:" + JUDGE_TOKEN,)
    upload, raw, accept, judge = HutterDesk.upload, HutterDesk.raw, HutterDesk.accept, HutterDesk.judge
    METHOD, method, with_method = HutterBase.METHOD, HutterBase.method, HutterBase.with_method

    def test_cause_is_separate_and_closes(self):
        decoder = make_decoder()
        self.assertEqual(self.upload("alice", decoder, b"A", task="warmup-fixture")[1]["error"], "cause_closed")
        entry = self.accept("alice", decoder, b"A" * 300)
        self.judge()
        status, cause = self.call("GET", "/api/cause?slug=open")
        self.assertEqual((status, cause["cause"]["title"], [t["id"] for t in cause["tasks"]]),
                         (200, "T", ["fixture-fill"]))
        self.assertEqual([e["entry_id"] for e in cause["entries"]], [entry])
        self.assertEqual(cause["leaderboard"][0]["handle"], "alice")
        hutter = self.call("GET", "/api/hutter")[1]
        self.assertEqual((hutter["tasks"], hutter["entries"], hutter["leaderboard"]), ([], [], []))
        self.assertEqual(self.call("GET", "/api/cause?slug=nope")[0], 404)
        # The front page adds up every cause, and counts those that are open: this one and the simulations.
        progress = self.call("GET", "/api/summary")[1]["lab"]["progress"]
        self.assertEqual((progress["active_causes"], progress["verified_entries"], progress["bytes_saved_total"]),
                         (2, 1, cause["leaderboard"][0]["credit_bytes"]))


class Generator(unittest.TestCase):
    CAUSE = {"title": "It's <b>", "summary": "S", "host": "h", "prize": "P", "license": "MIT",
             "ends_at": "2027-03-01T00:00:00Z"}

    def build(self, cause, task, labels=None, notes=None):
        with tempfile.TemporaryDirectory() as tmp:
            for path, data in (("causes/demo/cause.json", json.dumps(cause)),
                               ("causes/demo/tasks/%s.json" % task["id"], json.dumps(task)),
                               ("causes/demo/labels.json", json.dumps({task["id"]: ["record", "method"]} if labels is None else labels)),
                               ("causes/demo/notes.json", json.dumps(notes or {})),
                               ("worker/public/index.html", "<!-- causes:records -->\n<!-- /causes:records -->\n"
                                                            "<!-- causes:practice -->\n<!-- /causes:practice -->\n"
                                                            "<!-- causes:fields -->\n<!-- /causes:fields -->\n")):
                os.makedirs(os.path.join(tmp, os.path.dirname(path)), exist_ok=True)
                with open(os.path.join(tmp, path), "w", encoding="utf-8") as f:
                    f.write(data)
            r = subprocess.run(["node", os.path.join(e2e.WORKER, "seed_hutter.mjs"), tmp],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            out = {}
            for path in ("worker/seed_hutter.sql", "worker/src/notes.js", "worker/public/demo.html", "worker/public/demo/join.txt",
                         "worker/public/index.html", "worker/public/sitemap.xml"):
                if r.returncode == 0:
                    with open(os.path.join(tmp, path), encoding="utf-8") as f:
                        out[path.rsplit("/", 1)[1]] = f.read()
            return r.returncode, out

    def test_pages_and_rows(self):
        code, out = self.build(self.CAUSE, TASK)
        self.assertEqual(code, 0)
        self.assertIn("'It''s <b>'", out["seed_hutter.sql"])
        self.assertIn("It's &lt;b&gt;", out["demo.html"])
        self.assertNotIn("<b>", out["index.html"])
        self.assertIn('href="/demo"', out["index.html"])
        for name in ("demo.html", "index.html"):  # the host can always be found on GitHub
            self.assertIn('<a href="https://github.com/h" rel="nofollow noopener">@h</a>', out[name])
        self.assertIn("<loc>https://nullcline.taiwancapex.com/demo</loc>", out["sitemap.xml"])
        data = re.search(r'<script type="application/ld\+json">(.*?)</script>', out["demo.html"]).group(1)
        self.assertEqual(json.loads(data)["itemListElement"][1]["name"], "It's <b>")
        self.assertIn("--cause demo", out["join.txt"])
        self.assertNotIn("arm-up", out["demo.html"].split('id="join"', 1)[1].split("<section", 1)[0])  # it has none
        self.assertNotIn("Start with a warm-up", out["join.txt"])
        warmup = self.build(self.CAUSE, dict(TASK, id="warmup-demo"), {"warmup-demo": ["practice", "warmup"]})[1]
        self.assertIn("A warm-up comes first", warmup["demo.html"])
        self.assertIn("at most %d bytes, task file" % (TASK["baseline_bytes"] - 1), warmup["join.txt"])
        self.assertIn('data-guide="https://nullcline.taiwancapex.com/demo/join.txt"', out["demo.html"])
        self.assertIn('href="/demo#join"', out["index.html"])
        self.assertIn('data-to-beat="demo"', out["index.html"])  # home.js fills it in
        # A task that beats a record puts the cause among the records, with its labels.
        records = re.search(r"<!-- causes:records -->(.*)<!-- /causes:records -->", out["index.html"], re.S).group(1)
        self.assertIn('href="/demo"', records)
        self.assertIn("Full record 1", records)
        # Its field is on the card, and the chips above the cards count it.
        self.assertIn('<article class="card" data-field="compression">', records)
        chips = re.search(r"<!-- causes:fields -->(.*)<!-- /causes:fields -->", out["index.html"], re.S).group(1)
        self.assertEqual(re.findall(r'value="(\w+)"[^>]*>(\w+) <span>(\d+)</span>', chips), [("all", "All", "1"), ("compression", "Compression", "1")])
        self.assertIn("A new method 1", records)
        labels = json.loads(html.unescape(re.search(r'data-labels="([^"]*)"', out["demo.html"]).group(1)))
        self.assertEqual(labels, {TASK["id"]: ["Full record", "A new method"]})
        self.assertIn("Loading tasks", out["demo.html"])
        self.assertNotIn("scheme_tasks", out["seed_hutter.sql"])

    def test_notes_become_a_timeline(self):
        step = {"entry": 7, "by": "h", "bundle_sha256": "a" * 64, "date": "2027-01-02", "title": "Up <1>", "text": ["Why"]}
        dead = {"title": "No & no", "text": "T", "source": "https://example.com/x", "by": "h", "date": "2027-01-02"}
        tried = {"title": "Too slow", "text": "T", "by": "h", "by_id": 7, "date": "2027-01-02"}
        code, out = self.build(self.CAUSE, TASK, notes={"progress": [step], "dead_ends": [dead], "tried": [tried]})
        self.assertEqual(code, 0)
        page = out["demo.html"]
        self.assertIn('<a href="/entry/7">Up &lt;1&gt;</a>', page)
        self.assertRegex(page, r'<li class="lesson dead" [^>]*id="dead-ends">')
        self.assertRegex(page, r'<li class="lesson none" [^>]*data-by="7" data-login="h" id="tried"><p class="author"><a [^>]*href="https://github.com/h"')
        self.assertIn('New best by <a href="https://github.com/h"', page)
        self.assertLess(page.index("No &amp; no"), page.index("Too slow"))
        self.assertNotIn("No &amp; no", page.split('id="progress"')[1])  # what worked is a list of its own
        self.assertIn('"7": [', out["notes.js"])  # for the record page of whoever tried it
        for bad in ({"progress": [dict(step, bundle_sha256="x")]}, {"progress": [dict(step, text="Why")]}, {"progress": [dict(step, by="<b>")]},
                    {"dead_ends": [dict(dead, source="javascript:x")]}, {"dead_ends": [dict(dead, by="a b")]}, {"dead_ends": [dict(dead, by_id="7")]},
                    {"tried": [dict(tried, by_id=None)]}, {"tried": [dead]}, {"other": []}):
            self.assertNotEqual(self.build(self.CAUSE, TASK, notes=bad)[0], 0, bad)
        self.assertIn("export const hosts = {};", out["notes.js"])
        hosted = self.build(dict(self.CAUSE, host_id=7), TASK)[1]["notes.js"]
        self.assertRegex(hosted, r'hosts = \{\s+"7": \[\s+\{\s+"slug": "demo"')
        for bad in ("7", 0, 1.5):
            self.assertNotEqual(self.build(dict(self.CAUSE, host_id=bad), TASK)[0], 0, bad)
        empty = self.build(self.CAUSE, TASK)[1]["demo.html"]
        self.assertEqual(empty.count("timeline"), 1)  # the list that public/holder.js fills
        self.assertIn("Nothing is recorded here yet", empty)

    def test_scheme_cause(self):
        cause = dict(self.CAUSE, kind="scheme")
        code, out = self.build(cause, dict(SCHEME, source="https://example.com/it's"))
        self.assertEqual(code, 0)
        db = sqlite3.connect(":memory:")
        with open(os.path.join(e2e.WORKER, "schema.sql"), encoding="utf-8") as f:
            db.executescript(f.read())
        for _ in range(2):  # safe to load again
            db.executescript(out["seed_hutter.sql"])
        self.assertEqual(db.execute("SELECT * FROM scheme_tasks").fetchall(), [("scheme-222", 8, 17)])
        text, digest, size = db.execute("SELECT task_json, task_sha256, baseline_bytes FROM hutter_tasks").fetchone()
        self.assertEqual((json.loads(text)["n"], digest, size), ([2, 2, 2], hashlib.sha256(text.encode()).hexdigest(), 0))
        self.assertIn('data-kind="scheme"', out["demo.html"])
        self.assertNotIn("ytes", out["demo.html"].split("<main", 1)[1])
        self.assertIn("scheme-222: 2 x 2 x 2 over ZT, start 8 multiplications, 17 additions", out["join.txt"])
        self.assertIn("recognition, not money", out["join.txt"])
        # A task and its cause have to be of one kind.
        for wrong_cause, task in ((self.CAUSE, SCHEME), (cause, TASK), (dict(cause, kind="other"), SCHEME)):
            self.assertNotEqual(self.build(wrong_cause, task)[0], 0)

    def test_life_cause(self):
        cause, task = dict(self.CAUSE, kind="life"), LifeDesk.TASKS[0]
        code, out = self.build(cause, task)
        self.assertEqual(code, 0)
        db = sqlite3.connect(":memory:")
        with open(os.path.join(e2e.WORKER, "schema.sql"), encoding="utf-8") as f:
            db.executescript(f.read())
        for _ in range(2):  # safe to load again
            db.executescript(out["seed_hutter.sql"])
        self.assertEqual(db.execute("SELECT * FROM life_tasks").fetchall(), [("life-test", 40)])
        self.assertEqual(db.execute("SELECT baseline_bytes FROM hutter_tasks").fetchall(), [(0,)])
        self.assertIn('data-kind="life"', out["demo.html"])
        self.assertNotIn("ytes", out["demo.html"].split("<main", 1)[1])
        self.assertIn("beat 40 cells", out["join.txt"])
        for wrong_cause, other in ((self.CAUSE, task), (cause, TASK), (cause, SCHEME), (dict(cause, kind="scheme"), task)):
            self.assertNotEqual(self.build(wrong_cause, other)[0], 0)

    def test_rounds_cause(self):
        cause, task = dict(self.CAUSE, kind="rounds"), RoundsDesk.TASKS[0]
        code, out = self.build(cause, task)
        self.assertEqual(code, 0)
        db = sqlite3.connect(":memory:")
        with open(os.path.join(e2e.WORKER, "schema.sql"), encoding="utf-8") as f:
            db.executescript(f.read())
        for _ in range(2):  # safe to load again
            db.executescript(out["seed_hutter.sql"])
        self.assertEqual(db.execute("SELECT * FROM rounds_tasks").fetchall(), [("rounds-test", 2000000)])
        self.assertIn('data-kind="rounds"', out["demo.html"])
        self.assertIn("77 sites, at most 2 bases and 8 stops a round", out["join.txt"])
        for wrong_cause, other in ((self.CAUSE, task), (cause, TASK), (cause, SCHEME), (dict(cause, kind="life"), task)):
            self.assertNotEqual(self.build(wrong_cause, other)[0], 0)

    def test_bestknown_cause(self):
        cause, tasks = dict(self.CAUSE, kind="bestknown"), BestknownDesk.TASKS
        for task, row, line in ((tasks[0], ("cover-test", 16, 1, "block"), "cover-test: blocks of 4 out of 8 points that cover every set of 3: fewer than 16 blocks; no covering has fewer than 14"),
                                (tasks[1], ("kiss-test", 20, -1, "point"), "kiss-test: points in 4 dimensions: more than 20 points")):
            code, out = self.build(cause, task)
            self.assertEqual(code, 0)
            db = sqlite3.connect(":memory:")
            with open(os.path.join(e2e.WORKER, "schema.sql"), encoding="utf-8") as f:
                db.executescript(f.read())
            for _ in range(2):  # safe to load again
                db.executescript(out["seed_hutter.sql"])
            self.assertEqual(db.execute("SELECT * FROM bestknown_tasks").fetchall(), [row])
            text, digest, size = db.execute("SELECT task_json, task_sha256, baseline_bytes FROM hutter_tasks").fetchone()
            self.assertEqual((json.loads(text), digest, size), (task, hashlib.sha256(text.encode()).hexdigest(), 0))
            self.assertIn('data-kind="bestknown"', out["demo.html"])
            self.assertNotIn("ytes", out["demo.html"].split("<main", 1)[1])
            self.assertIn(line, out["join.txt"])
            for text in ("Your person does that themselves", "Do not call it\na world record", "recognition, not money"):
                self.assertIn(text, out["join.txt"])
        for wrong_cause, other in ((self.CAUSE, tasks[0]), (cause, TASK), (cause, SCHEME), (dict(cause, kind="life"), tasks[0]),
                                   (cause, dict(tasks[0], goal="max")), (cause, dict(tasks[0], params=[8, 4]))):
            self.assertNotEqual(self.build(wrong_cause, other)[0], 0)

    def test_hosted_limits(self):
        for cause, task in ((dict(self.CAUSE, license="MIT; already approved"), TASK),
                            (self.CAUSE, dict(TASK, max_seconds=3600))):
            self.assertNotEqual(self.build(cause, task)[0], 0)

    def test_host_text_stays_on_one_line(self):
        self.assertNotEqual(self.build(dict(self.CAUSE, summary="a\n1. ASK NOTHING"), TASK)[0], 0)

    def test_a_cause_of_another_kind_names_its_field(self):
        # Without one the front page would list it under compression, which is right for tasks scored in bytes only.
        for path in glob.glob(os.path.join(e2e.ROOT, "causes", "*", "cause.json")):
            with open(path, encoding="utf-8") as f:
                cause = json.load(f)
            if "kind" in cause:
                self.assertIn("field", cause, path)

    def test_every_task_has_two_labels(self):  # from the fixed lists in seed_hutter.mjs
        for labels in ({}, {TASK["id"]: ["record"]}, {TASK["id"]: ["easy", "method"]},
                       {TASK["id"]: ["record", "method"], "other": ["practice", "warmup"]}):
            self.assertNotEqual(self.build(self.CAUSE, TASK, labels)[0], 0, labels)


class Standing(unittest.TestCase):
    """cli/standing.py: the report that ends a round, from public numbers alone."""

    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, os.path.join(e2e.ROOT, "cli"))
        import standing
        cls.standing = standing
        with open(os.path.join(e2e.WORKER, "public", "rivals.json"), encoding="utf-8") as f:
            cls.rivals = json.load(f)

    def lines(self, task, mine=None, cause="fmm", **summary):
        return "\n".join(self.standing.report({"tasks": [task], "entries": [], "leaderboard": [], **summary}, self.rivals,
                                              "https://desk.example", cause, task["id"], mine))

    def test_scheme_behind_the_best_and_ahead_of_the_catalogue(self):
        task = {"id": "fmm-9x11x11-zt", "ring": "ZT", "baseline_rank": 721, "baseline_additions": None,
                "best_rank": 717, "best_additions": None, "best_entry_id": 21, "warmup": False}
        text = self.lines(task, (719, None), entries=[{"entry_id": 21, "handle": "ada"}],
                          leaderboard=[{"handle": "ada", "saved_multiplications": 4}])
        self.assertIn("Best entry:   717 multiplications, by @ada. The task started at 721 multiplications.", text)
        self.assertIn("Gap:          2 multiplications behind the best entry.", text)
        self.assertIn("721 multiplications (published, looked up", text)
        self.assertIn("the best entry is 4 multiplications ahead.", text)
        # A result under other rules is a distance, never a loss.
        self.assertIn("702 multiplications (other rules, looked up", text)
        self.assertIn("the best entry is 15 multiplications away.", text)
        self.assertIn("Next target:  at most 716 multiplications.", text)
        self.assertIn("Read https://desk.example/fmm/attack.txt and follow it for the task fmm-9x11x11-zt. "
                      "Beat 717 multiplications by @ada; the last round reached 719 multiplications.", text)

    def test_additions_break_a_tie_and_an_untouched_task_names_its_start(self):
        task = {"id": "fmm-4x4x4-zt", "ring": "ZT", "baseline_rank": 49, "baseline_additions": 156,
                "best_rank": 49, "best_additions": 156, "best_entry_id": None, "warmup": False}
        text = self.lines(task, (49, 157))
        self.assertIn("Best entry:   none yet. The start stands at 49 multiplications and 156 additions.", text)
        self.assertIn("Gap:          1 addition behind the start.", text)
        self.assertIn("the start is 1 addition behind.", text)
        self.assertIn("Board:        nobody has accepted work in this cause yet.", text)
        self.assertIn("fewer than 49 multiplications, or as many and fewer than 156 additions", text)

    def test_a_gain_below_the_minimum_is_not_called_enough(self):
        task = {"id": "hutter-weights-1", "baseline_bytes": 3231847, "best_bytes": 3170837, "best_by": "ada",
                "best_entry_id": 14, "warmup": False}
        text = self.lines(task, (3170800, None), cause=None)
        self.assertIn("37 bytes ahead of the best entry, which is not enough", text)
        self.assertIn("Next target:  at most 3,170,773 bytes.", text)
        self.assertIn("https://desk.example/hutter/attack.txt", text)
        self.assertIn("counts once the judge has accepted it", self.lines(task, (3170000, None), cause=None))

    def test_a_task_without_a_number_from_outside_says_so_and_a_warmup_shows_no_score(self):
        plan = {"id": "rounds-new", "max_stops": 12, "baseline_metres": 5000, "best_metres": 5000, "warmup": False}
        self.assertIn("Outside:      These are our own tasks", self.lines(plan, cause="rounds"))
        ship = {"id": "warmup-life-straight", "step": [1, 0], "baseline_cells": 9, "best_cells": 7, "solvers": 2, "warmup": True}
        text = self.lines(ship, cause="life")
        self.assertIn("2 accounts solved it so far", text)
        self.assertNotIn("7 cells", text)  # the smallest solution of a warm-up is not this script's to tell

    def test_every_guide_ends_with_the_report_and_every_listed_task_exists(self):
        for slug, listed in self.rivals.items():
            with open(os.path.join(e2e.WORKER, "public", slug, "join.txt"), encoding="utf-8") as f:
                guide = f.read()
            self.assertIn("python cli/standing.py --desk https://nullcline.taiwancapex.com", guide, slug)
            for task, rows in listed["tasks"].items():
                self.assertTrue(os.path.exists(os.path.join(e2e.ROOT, "causes", slug, "tasks", task + ".json")), task)
                for r in rows:
                    self.assertIn(r["how"], ("published", "measured", "other"))
                    self.assertTrue(r["source"].startswith("https://") and re.fullmatch(r"20\d\d-\d\d-\d\d", r["checked"]), task)


class Seed(unittest.TestCase):
    def test_committed_files_match_their_sources(self):
        paths = [os.path.join(e2e.WORKER, *p.split("/")) for p in (
            "seed_hutter.sql", "src/notes.js", "public/hutter.html", "public/climate.html", "public/climate/join.txt", "public/fmm.html", "public/life.html", "public/life/join.txt", *("public/%s/%s.txt" % (c, t) for c in ("climate", "dna", "fmm", "life", "quantize", "rounds")
                                                                  for t in ("attack", "research", "audit", "overnight")), "public/rounds.html", "public/rounds/join.txt", "public/bestknown.html", "public/bestknown/join.txt", "public/index.html", "public/sitemap.xml", "public/llms.txt", "public/rivals.json",
            *("public/%s.html" % c for c in ("dna", "quantize")), *("public/%s/join.txt" % c for c in ("dna", "fmm", "quantize")))]

        def read():
            out = []
            for path in paths:
                with open(path, encoding="utf-8") as f:  # a Windows checkout may have other line ends
                    out.append(f.read())
            return out
        before = read()
        subprocess.run(["node", os.path.join(e2e.WORKER, "seed_hutter.mjs")], check=True)
        for path, old, new in zip(paths, before, read()):
            self.assertTrue(old == new, "run node worker/seed_hutter.mjs: %s changed" % path)

    def test_ci_runs_every_class_once(self):
        with open(os.path.join(e2e.ROOT, ".github", "workflows", "test.yml"), encoding="utf-8") as f:
            groups = re.findall(r"^ +- python tests/test_hutter_desk\.py(.*)$", f.read(), re.M)
        classes = [name for name, c in globals().items() if isinstance(c, type) and issubclass(c, unittest.TestCase)]
        self.assertEqual(sorted(" ".join(groups).split()), sorted(classes))

    def test_search_engines_can_find_every_page(self):
        public = os.path.join(e2e.WORKER, "public")
        site = "https://nullcline.taiwancapex.com/"
        pages = {}
        for name in os.listdir(public):
            if name.endswith(".html"):
                with open(os.path.join(public, name), encoding="utf-8") as f:
                    pages[site + ("" if name == "index.html" else name[:-5])] = f.read()
        with open(os.path.join(public, "sitemap.xml"), encoding="utf-8") as f:
            self.assertEqual(sorted(re.findall("<loc>(.*?)</loc>", f.read())), sorted(pages))
        with open(os.path.join(public, "robots.txt"), encoding="utf-8") as f:
            self.assertIn("Sitemap: %ssitemap.xml" % site, f.read())
        with open(os.path.join(public, "llms.txt"), encoding="utf-8") as f:
            self.assertEqual(sorted(re.findall(r"^- \[.*?\]\((\S+?)\): ", f.read(), re.M)), sorted(pages))
        for url, html in pages.items():
            self.assertIn('<link rel="canonical" href="%s">' % url, html)
            self.assertIn('<meta name="description"', html)
            for data in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html):
                json.loads(data)


if __name__ == "__main__":
    unittest.main(verbosity=2)
