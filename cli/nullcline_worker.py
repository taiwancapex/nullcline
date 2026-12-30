#!/usr/bin/env python3
"""Nullcline contributor worker (standard library only).

    python cli/nullcline_worker.py --desk http://127.0.0.1:8787 --handle mygithub --max-tasks 5

Signs in with GitHub (device flow, no permissions requested), leases compute
tasks from a Desk, runs them with the local sim/engine.py and submits the
results. The Desk token is kept in ~/.nullcline/credentials.json; --logout
revokes and removes it.
"""
import argparse
import importlib.util
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

USER_AGENT = "nullcline-worker/0.1.0"
BEAT_SECONDS = 300  # leases last 20 minutes
VERIFICATION_URI = "https://github.com/login/device"
STAR = "The code is at https://github.com/taiwancapex/nullcline. A star there helps others find open problems."
HERE = os.path.dirname(os.path.abspath(__file__))


def printable(value):
    """Drop control characters, so a desk cannot send terminal escape codes."""
    if isinstance(value, str):
        return "".join(c for c in value if c.isprintable())
    if isinstance(value, list):
        return [printable(v) for v in value]
    if isinstance(value, dict):
        return {printable(k): printable(v) for k, v in value.items()}
    return value


class DeskError(Exception):
    def __init__(self, status, code, message):
        super().__init__("%s (%s): %s" % (code, status, message))
        self.status = status
        self.code = code


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib would forward the Authorization header to the redirect target."""

    def redirect_request(self, *args):
        return None


class Desk:
    def __init__(self, base):
        if urllib.parse.urlsplit(base).scheme not in ("http", "https"):
            raise SystemExit("--desk must be an http(s) URL")
        self.base = base.rstrip("/")
        parts = urllib.parse.urlsplit(self.base)
        if parts.scheme == "http" and parts.hostname not in ("127.0.0.1", "localhost", "::1"):
            raise SystemExit("refusing to send credentials over plain http; use an https --desk")
        self.token = None
        self._opener = urllib.request.build_opener(NoRedirect)

    def call(self, method, path, query=None, body=None, attempts=4, raw=None):
        url = self.base + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        data = raw if body is None else json.dumps(body).encode("utf-8")
        if method == "POST" and data is None:
            data = b""
        headers = {"User-Agent": USER_AGENT, "Content-Type": "application/octet-stream" if raw else "application/json"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        for attempt in range(1, attempts + 1):
            try:
                with self._opener.open(req, timeout=300 if raw else 30) as res:
                    return printable(json.load(res))
            except urllib.error.HTTPError as e:
                try:
                    with e:
                        err = printable(json.load(e))
                    error = DeskError(e.code, err["error"], err["message"])
                except (ValueError, KeyError, TypeError):
                    error = DeskError(e.code, "http_error", str(e.reason))
                if error.code == "rate_limited" and attempt < attempts:
                    print("        rate limited; waiting 60 s", flush=True)
                    time.sleep(60)
                    continue
                if e.code < 500 or attempt == attempts:
                    raise error from None
            except OSError as e:  # includes URLError and timeouts
                if attempt == attempts:
                    raise DeskError(0, "unreachable", str(e)) from None
            time.sleep(2 ** (attempt - 1))


def credentials_path():
    return os.environ.get("NULLCLINE_CREDENTIALS") or os.path.join(
        os.path.expanduser("~"), ".nullcline", "credentials.json")


def read_credentials():
    try:
        with open(credentials_path(), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_credentials(data):
    path = credentials_path()
    os.makedirs(os.path.dirname(os.path.abspath(path)), mode=0o700, exist_ok=True)
    tmp = path + ".tmp"
    # Created owner-only, so the token is never readable by others (POSIX).
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def sign_in(desk):
    """Reuse the stored token or run the GitHub device flow; returns the handle."""
    stored = read_credentials().get(desk.base)
    if isinstance(stored, str):
        desk.token = stored
        try:
            return desk.call("GET", "/auth/me")["handle"]
        except DeskError as e:
            if e.status != 401:
                raise
            desk.token = None

    d = desk.call("POST", "/auth/device")
    if d["verification_uri"] != VERIFICATION_URI:
        raise SystemExit("this desk sent an unexpected sign-in address; not continuing")
    print("Sign in with GitHub: open %s and enter the code %s\n"
          "GitHub must name the Nullcline app and list no permissions beyond public data; "
          "cancel if it shows anything else." % (VERIFICATION_URI, d["user_code"]), flush=True)
    interval = d["interval"]
    deadline = time.monotonic() + d["expires_in"]
    while time.monotonic() < deadline:
        time.sleep(interval)
        r = desk.call("POST", "/auth/token", body={"device_code": d["device_code"]})
        if r["status"] == "ok":
            desk.token = r["token"]
            write_credentials(dict(read_credentials(), **{desk.base: r["token"]}))
            return r["handle"]
        interval = r.get("interval") or interval
    raise DeskError(410, "device_code_expired", "the code has expired; run the command again")


def sign_out(desk):
    creds = read_credentials()
    desk.token = creds.pop(desk.base, None)
    if not desk.token:
        print("Not signed in to %s." % desk.base)
        return
    try:
        desk.call("POST", "/auth/logout")
    except DeskError as e:
        if e.status != 401:  # 401: already expired, nothing left to revoke
            raise
    write_credentials(creds)
    print("Signed out of %s." % desk.base)


class Heartbeat:
    """Renews a lease in the background while the simulation runs."""

    def __init__(self, desk, lease_id, interval):
        self._desk, self._lease, self._interval = desk, lease_id, interval
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True)

    def _loop(self):
        while not self._stop.wait(self._interval):
            try:
                self._desk.call("POST", "/desk/beat", {"lease": self._lease}, attempts=1)
                print("        heartbeat: lease renewed", flush=True)
            except DeskError as e:
                print("        heartbeat failed: %s" % e, flush=True)

    def __enter__(self):
        self._thread.start()

    def __exit__(self, *exc):
        self._stop.set()
        self._thread.join(timeout=35)


def load_engine(path):
    candidates = [path] if path else [
        os.path.join(HERE, "..", "sim", "engine.py"), os.path.join(HERE, "engine.py")]
    for c in candidates:
        if os.path.isfile(c):
            spec = importlib.util.spec_from_file_location("nullcline_engine", c)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
    raise SystemExit("cannot find sim/engine.py; pass --engine PATH")


def feedback(r):
    votes = "%d/%d matching" % (r["agreeing"], r["required"])
    if r["consensus"] == "verified":
        msg = "VERIFIED, consensus reached (%s)" % votes
        if r["discovered_by"]:
            msg += "; discovery credited to @%s" % r["discovered_by"]
        if r["evidence_task_id"]:
            msg += "; opened %s" % r["evidence_task_id"]
        return msg
    if r["consensus"] == "disputed":
        return "DISPUTED, another handle submitted a different hash (%s); needs a tie-breaker" % votes
    return "PENDING, waiting for another contributor (%s)" % votes


def run_one(desk, engine, handle, label, beat_seconds):
    """Process one task. Returns False when the desk has none to offer."""
    got = desk.call("GET", "/desk/next", {"handle": handle, "kind": "compute"})
    task = got["task"]
    if task is None:
        return False
    want = engine.scenario_version(task["scenario_id"])
    if task["engine_version"] != want:
        raise SystemExit("the desk wants %s version %s but this checkout has %s; update it"
                         % (task["scenario_id"], task["engine_version"], want))
    print("[%s] %s  %s  seed=%d" % (label, task["id"],
                                    engine.canonical_json(task["params"]), task["seed"]), flush=True)
    lease_id = got["lease"]["lease_id"]
    start = time.monotonic()
    with Heartbeat(desk, lease_id, beat_seconds):
        result = engine.run(task["scenario_id"], task["params"], task["seed"])
    digest = result.pop("state_hash")
    print("        phase=%s  %.2fs\n        sha256=%s"
          % (result["phase_label"], time.monotonic() - start, digest), flush=True)
    reply = desk.call("POST", "/desk/submit", body={
        "lease_id": lease_id, "handle": handle, "state_hash": digest,
        "result_json": engine.canonical_json(result), "doi_citations": []})
    print("        " + feedback(reply), flush=True)
    return True


def main(argv=None):
    ap = argparse.ArgumentParser(description="Nullcline contributor worker")
    ap.add_argument("--desk", required=True, help="Desk base URL")
    ap.add_argument("--handle", help="stop unless signed in as this GitHub handle")
    ap.add_argument("--logout", action="store_true", help="end all your sessions on this desk and exit")
    ap.add_argument("--max-tasks", type=int, default=5)
    ap.add_argument("--engine", help="path to engine.py (default: ../sim/engine.py)")
    ap.add_argument("--beat-seconds", type=float, default=BEAT_SECONDS,
                    help="heartbeat interval (default: %(default)s)")
    a = ap.parse_args(argv)
    desk = Desk(a.desk)
    try:
        if a.logout:
            sign_out(desk)
            return 0
        engine = load_engine(a.engine)
        handle = sign_in(desk)
    except DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130
    if a.handle and a.handle.lstrip("@").lower() != handle:
        print("Signed in as @%s, not @%s; use --logout to switch accounts."
              % (handle, a.handle.lstrip("@")), file=sys.stderr)
        return 1
    print("Nullcline worker: engine core %s, desk %s, handle @%s"
          % (engine.CORE_VERSION, desk.base, handle), flush=True)
    done = 0
    try:
        while done < a.max_tasks:
            if not run_one(desk, engine, handle, "%d/%d" % (done + 1, a.max_tasks), a.beat_seconds):
                print("No task available for this handle right now.")
                break
            done += 1
    except DeskError as e:
        print("Desk error: %s" % e, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Interrupted; the unfinished lease expires within 20 minutes.")
        return 130
    finally:
        print("Finished: %d task(s) submitted." % done, flush=True)
        if done:
            print(STAR, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
