// Time stamps of the register: outside authorities sign the hash of its newest line. The line holds the hash of the line
// before it, so one stamp shows that every line up to that one existed at the time the authority names.
//   node cli/register_stamp.mjs          checks the chain, sends one sha256 to each authority, keeps the replies
//   node cli/register_stamp.mjs --check  checks every kept stamp against the register as it is now; sends the authorities nothing
// The replies are worker/public/register-stamps/<line>.<authority>.tsr. Needs openssl (Git for Windows has it).
// STAMP_DIR, STAMP_CA (root certificates) and STAMP_TSA (JSON: name to address) change the defaults.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkChain, download } from "./register.mjs";

const DIR = process.env.STAMP_DIR || fileURLToPath(new URL("../worker/public/register-stamps", import.meta.url));
// Plain http is how these authorities are run: the reply is signed, and what is sent is a public hash.
const TSA = process.env.STAMP_TSA ? JSON.parse(process.env.STAMP_TSA)
  : { digicert: "http://timestamp.digicert.com", sectigo: "http://timestamp.sectigo.com" };
const CA = [process.env.STAMP_CA, process.env.SSL_CERT_FILE, "/etc/ssl/certs/ca-certificates.crt",
  "C:/Program Files/Git/mingw64/etc/ssl/certs/ca-bundle.crt", "C:/Program Files/Git/usr/ssl/certs/ca-bundle.crt",
  "/etc/ssl/cert.pem"].find((f) => f && existsSync(f));

const ssl = (...args) => execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
const reason = (err) => String(err.stderr || err.message).trim().split("\n").pop();

// The time in a reply that verifies against `hash`, and an error for any other.
function verify(file, hash) {
  if (!CA) throw new Error("no file of root certificates found: set STAMP_CA");
  ssl("ts", "-verify", "-digest", hash, "-in", file, "-CAfile", CA);
  return /^Time stamp: (.+)$/m.exec(ssl("ts", "-reply", "-in", file, "-text"))?.[1];
}

async function stamp(lines) {
  const n = lines.length, { hash } = lines[n - 1], tmp = mkdtempSync(join(tmpdir(), "nc-stamp-"));
  let bad = 0;
  mkdirSync(DIR, { recursive: true });
  try {
    for (const [name, url] of Object.entries(TSA)) {
      const out = join(DIR, `${n}.${name}.tsr`);
      if (existsSync(out)) {
        console.log(`${name}: line ${n} is stamped already`);
        continue;
      }
      try {
        const query = join(tmp, `${name}.tsq`), reply = join(tmp, `${name}.tsr`);
        ssl("ts", "-query", "-digest", hash, "-sha256", "-cert", "-out", query);
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/timestamp-query" }, body: readFileSync(query), signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        writeFileSync(reply, Buffer.from(await res.arrayBuffer()));
        const time = verify(reply, hash); // a reply that does not verify is not kept
        writeFileSync(out, readFileSync(reply));
        console.log(`${name}: stamped line ${n}, ${time}`);
      } catch (err) {
        bad++;
        console.error(`${name}: no stamp (${reason(err)})`);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return bad;
}

function check(lines) {
  const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith(".tsr")).sort((a, b) => parseInt(a) - parseInt(b)) : [];
  let bad = 0;
  for (const file of files) {
    try {
      const line = lines[parseInt(file) - 1];
      if (!line) throw new Error("the register has no such line");
      console.log(`${file}: good, ${verify(join(DIR, file), line.hash)}`);
    } catch (err) {
      bad++;
      console.error(`${file}: ${reason(err)}`);
    }
  }
  if (!files.length) console.log("No stamps yet.");
  return bad;
}

try {
  const { values: v } = parseArgs({ options: { desk: { type: "string", default: "https://nullcline.taiwancapex.com" }, check: { type: "boolean" } } });
  const lines = await download(v.desk);
  checkChain(lines); // a stamp of a broken chain would say nothing
  if (!lines.length) console.log("The register has no lines yet.");
  else if (v.check ? check(lines) : await stamp(lines)) process.exitCode = 1;
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
