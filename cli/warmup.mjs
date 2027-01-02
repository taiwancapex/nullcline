// Tries a warm-up by hand, with Node and nothing else to install:
//   node cli/warmup.mjs warmup-dna-16k
// The first run copies a starter into work/<task>/. Edit encode.mjs and decoder.ts there and run
// it again. The compiler (AssemblyScript) is fetched by npx. Nothing is sent anywhere.
import { execSync, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verify } from "../causes/hutter/verify.mjs";

const COMPILER = "assemblyscript@0.28.21";
// The warm-ups whose target this repository can write by itself.
const TASKS = {
  "warmup-dna-16k": "dna",
  "warmup-1-squares": "hutter",
  "warmup-2-rule110": "hutter",
};
const root = fileURLToPath(new URL("..", import.meta.url));
const [id] = process.argv.slice(2);
const cause = Object.hasOwn(TASKS, id ?? "") ? TASKS[id] : null;
if (!cause) {
  console.error(`usage: node cli/warmup.mjs ${Object.keys(TASKS).join("|")}`);
  process.exit(2);
}

const dir = join(root, "work", id);
mkdirSync(dir, { recursive: true });
for (const name of ["encode.mjs", "decoder.ts"]) {
  if (!existsSync(join(dir, name))) copyFileSync(join(root, "causes", "hutter", "starter-as", name), join(dir, name));
}
const target = join(dir, `${id}.bin`);
if (!existsSync(target)) {
  const script = cause === "dna" ? [join(root, "causes", "dna", "rebuild.mjs"), target, id]
    : [join(root, "causes", "hutter", "warmups.mjs"), dir];
  execFileSync(process.execPath, script, { stdio: "ignore" });
}
const task = JSON.parse(readFileSync(join(root, "causes", cause, "tasks", `${id}.json`), "utf8"));

const wasm = join(dir, "decoder.wasm"), blobFile = join(dir, "blob.bin");
try {
  // One command line, so that it also runs with npx.cmd on Windows.
  execSync(`npx --yes -p ${COMPILER} asc "${join(dir, "decoder.ts")}" --runtime stub --use abort= -Oz `
    + `--maximumMemory ${task.max_memory_mib * 16} -o "${wasm}"`, { stdio: "inherit" });
} catch {
  console.error("The decoder did not compile; see above.");
  process.exit(1);
}
const { default: encode } = await import(pathToFileURL(join(dir, "encode.mjs")).href);
const blob = Buffer.from(encode(readFileSync(target)));
writeFileSync(blobFile, blob);

const here = (file) => relative(process.cwd(), file);
let result;
try {
  ({ result } = await verify(task, readFileSync(wasm), blob));
} catch (error) {
  console.log(`\nRejected: ${error.code ?? error.message}. Edit ${here(dir)} and run this again.`);
  process.exit(1);
}
const most = task.baseline_bytes - 1;
console.log(`\nThe output is exact. Decoder ${result.decoder_bytes} + blob ${result.blob_bytes} = ${result.total_bytes} bytes; at most ${most} pass.`);
if (result.total_bytes > most) {
  console.log(`Make it ${result.total_bytes - most} bytes smaller: edit encode.mjs and decoder.ts in ${here(dir)}, then run this again.`);
  process.exit(1);
}
console.log(`It passes. To send it you need Python 3.8+ and a GitHub account; the solution stays private:
  python cli/hutter_submit.py --desk https://nullcline.taiwancapex.com ${cause === "hutter" ? "" : `--cause ${cause} `}--task ${id} --decoder "${here(wasm)}" --blob "${here(blobFile)}"`);
