// cli/register_stamp.mjs against a register and a time stamp authority of our own, made with openssl.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../cli/register_stamp.mjs", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "nc-stamp-test-"));
const at = (name) => join(tmp, name).replaceAll("\\", "/");
const ssl = (...args) => execFileSync("openssl", args, { stdio: "ignore" });

let lines = [], server, base;
function register(tasks) {
  let prev = "0".repeat(64);
  lines = tasks.map((task_id, i) => {
    const line = JSON.stringify({ n: i + 1, prev, task_id });
    prev = createHash("sha256").update(line).digest("hex");
    return { line, hash: prev };
  });
}

before(async () => {
  writeFileSync(at("ca.cnf"), "[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[tsa]\nextendedKeyUsage=critical,timeStamping\n");
  writeFileSync(at("ts.cnf"), `[tsa]\ndefault_tsa=t\n[t]\nserial=${at("serial")}\nsigner_cert=${at("tsa.pem")}\nsigner_key=${at("tsa.key")}\nsigner_digest=sha256\ndefault_policy=1.2.3.4\ndigests=sha256\n`);
  writeFileSync(at("serial"), "01\n");
  const key = (name) => ["-newkey", "rsa:2048", "-nodes", "-keyout", at(`${name}.key`)];
  ssl("req", "-x509", ...key("ca"), "-out", at("ca.pem"), "-subj", "/CN=Test root", "-days", "2", "-config", at("ca.cnf"), "-extensions", "ca");
  ssl("req", "-new", ...key("tsa"), "-out", at("tsa.csr"), "-subj", "/CN=Test authority", "-config", at("ca.cnf"));
  ssl("x509", "-req", "-in", at("tsa.csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-CAcreateserial", "-out", at("tsa.pem"), "-days", "2", "-extfile", at("ca.cnf"), "-extensions", "tsa");
  server = createServer((req, res) => {
    if (req.method === "GET") return res.end(JSON.stringify({ page_size: 500, lines }));
    const body = [];
    req.on("data", (d) => body.push(d));
    req.on("end", () => {
      writeFileSync(at("query.tsq"), Buffer.concat(body));
      ssl("ts", "-reply", "-config", at("ts.cnf"), "-queryfile", at("query.tsq"), "-out", at("reply.tsr"));
      res.end(readFileSync(at("reply.tsr")));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});

const run = (...args) => new Promise((done) => {
  const env = { ...process.env, STAMP_DIR: at("stamps"), STAMP_CA: at("ca.pem"), STAMP_TSA: JSON.stringify({ own: `${base}/tsa` }) };
  execFile("node", [SCRIPT, "--desk", base, ...args], { env }, (err, out, errors) => done({ code: err?.code ?? 0, out: out + errors }));
});

test("a stamp holds while the lines up to it stay, and fails when one of them changes", async () => {
  register(["a", "b"]);
  assert.match((await run()).out, /own: stamped line 2, .+GMT/);
  assert.deepEqual(readdirSync(at("stamps")), ["2.own.tsr"]);
  assert.match((await run()).out, /stamped already/);

  register(["a", "b", "c"]); // the register grows
  let r = await run("--check");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /2\.own\.tsr: good/);

  register(["x", "b", "c"]); // rewritten from the start, with a chain that is in order again
  r = await run("--check");
  assert.equal(r.code, 1, r.out);

  register(["a"]); // lines taken away
  assert.match((await run("--check")).out, /no such line/);
});

test("a chain that does not follow is not stamped", async () => {
  register(["a", "b"]);
  lines.reverse();
  const r = await run();
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(readdirSync(at("stamps")), ["2.own.tsr"]);
});
