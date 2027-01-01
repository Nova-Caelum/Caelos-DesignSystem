import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = (message) => { throw new Error(`Pinned behaviour migration refused: ${message}`); };

// The same names that run-behaviours.mjs loads as lists.
const isList = (file) => path.posix.basename(file) === "behaviours.json" || file.endsWith(".behaviours.json");
const sameBytes = (a, b) => Buffer.from(a).equals(Buffer.from(b));

// A trusted record approves one exact replacement, not an app-controlled escape hatch. It names each list that
// changes; everything else under behaviours/ stays as the base has it. Every argument is content by repository
// path: all of behaviours/ at the base and at the head, and the pinned head files.
export function validateMigration(record, { baseFolder, headFolder, headFiles }) {
  const lists = Object.entries(record.lists ?? {});
  if (lists.length === 0) fail("no list is named");
  for (const file of Object.keys(headFolder)) {
    if (!Object.hasOwn(baseFolder, file)) fail(`the head adds ${file}`);
  }
  for (const [file, content] of Object.entries(baseFolder)) {
    if (!Object.hasOwn(headFolder, file)) fail(`the head removes ${file}`);
    if (!Object.hasOwn(record.lists, file) && !sameBytes(content, headFolder[file])) fail(`file changed and is not a named list: ${file}`);
  }
  for (const [file, hash] of Object.entries(record.replacementFiles)) {
    if (!headFiles[file] || sha256(headFiles[file]) !== hash) fail(`replacement hash differs: ${file}`);
  }
  for (const [file, { baseSha256, obligations }] of lists) {
    if (!isList(file)) fail(`not a behaviour list: ${file}`);
    if (!Object.hasOwn(baseFolder, file)) fail(`named list is not in the base: ${file}`);
    if (sha256(baseFolder[file]) !== baseSha256) fail(`base list hash differs: ${file}`);
    if (!record.replacementFiles[file] || sha256(headFolder[file]) !== record.replacementFiles[file]) {
      fail(`replacement list is not pinned: ${file}`);
    }
    if (sameBytes(baseFolder[file], headFolder[file])) fail(`named list did not change: ${file}`);
    const before = JSON.parse(baseFolder[file]);
    const after = JSON.parse(headFolder[file]);
    const screen = path.posix.normalize(path.posix.join(path.posix.dirname(file), after.screen));
    if (screen.startsWith("../") || path.posix.isAbsolute(screen) || !record.replacementFiles[screen]) fail(`screen source is not pinned: ${file}`);
    const oldIds = before.lines.map((line) => line.id);
    const newIds = after.lines.map((line) => line.id);
    if (new Set(oldIds).size !== oldIds.length || new Set(newIds).size !== newIds.length) fail(`duplicate behaviour IDs: ${file}`);
    const mapped = Object.keys(obligations);
    if (mapped.length !== oldIds.length || oldIds.some((id) => !Object.hasOwn(obligations, id))) fail(`not every base obligation is mapped: ${file}`);
    const targets = Object.values(obligations);
    if (new Set(targets).size !== targets.length || targets.some((id) => !newIds.includes(id))) fail(`obligation was deleted or merged with another: ${file}`);
    for (const line of before.lines) {
      if (after.lines.find((candidate) => candidate.id === obligations[line.id]).kind !== line.kind) fail(`obligation kind changed: ${line.id}`);
    }
  }
}

export function selectBaseBehaviours({ repository, baseSha, headSha, app, baseTree }, records) {
  const matching = records.filter((record) => record.repository === repository && record.baseSha === baseSha);
  if (matching.length === 0) return path.join(baseTree, "behaviours");
  if (matching.length !== 1) fail("ambiguous trusted records");
  const record = matching[0];
  if (headSha !== record.replacementSha) fail("replacement commit differs");
  const git = (...args) => execFileSync("git", ["-C", app, ...args], { maxBuffer: 8 * 1024 * 1024 });
  // -z, so that git does not quote an unusual name and hide it from the rules.
  const folderAt = (sha) => Object.fromEntries(git("ls-tree", "-r", "-z", sha, "--", "behaviours").toString().split("\0").filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf("\t");
      const [mode, , object] = entry.slice(0, tab).split(" ");
      const file = entry.slice(tab + 1);
      if (mode !== "100644") fail(`not a plain file: ${file}`);
      return [file, git("cat-file", "blob", object)];
    }));
  const headFiles = {};
  for (const file of Object.keys(record.replacementFiles)) {
    if (path.posix.normalize(file) !== file || file.startsWith("../") || path.posix.isAbsolute(file)) fail("invalid pinned path");
    const committed = git("show", `${headSha}:${file}`);
    const present = readFileSync(path.join(app, file));
    if (!committed.equals(present)) fail(`checkout differs from replacement commit: ${file}`);
    headFiles[file] = present;
  }
  const headFolder = folderAt(headSha);
  validateMigration(record, { baseFolder: folderAt(baseSha), headFolder, headFiles });
  // The base run reads the whole folder from the checkout, so all of it must be the replacement commit's.
  const checkoutFiles = (folder) => readdirSync(path.join(app, folder), { withFileTypes: true }).flatMap((entry) => {
    const file = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return checkoutFiles(file);
    if (!entry.isFile() || !Object.hasOwn(headFolder, file) || !headFolder[file].equals(readFileSync(path.join(app, file)))) {
      fail(`checkout differs from replacement commit: ${file}`);
    }
    return [file];
  });
  if (checkoutFiles("behaviours").length !== Object.keys(headFolder).length) fail("checkout differs from replacement commit: a file is missing");
  const total = Object.values(record.lists).reduce((sum, { obligations }) => sum + Object.keys(obligations).length, 0);
  console.error(`Approved pinned migration ${record.id}: all ${total} base obligations of ${Object.keys(record.lists).length} named lists run through the replacement lists; runtime and coverage gates remain mandatory.`);
  return path.join(app, "behaviours");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [repository, baseSha, headSha, app, baseTree, ...extra] = process.argv.slice(2);
    if (!repository || !/^[a-f0-9]{40}$/.test(baseSha ?? "") || !/^[a-f0-9]{40}$/.test(headSha ?? "") || !app || !baseTree || extra.length) {
      fail("expected repository, base SHA, head SHA, app path and base tree path");
    }
    // Only the trusted checker checkout supplies approval records. There is no CLI override.
    const records = JSON.parse(readFileSync(new URL("./approved-migrations.json", import.meta.url), "utf8"));
    console.log(selectBaseBehaviours({ repository, baseSha, headSha, app, baseTree }, records));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
