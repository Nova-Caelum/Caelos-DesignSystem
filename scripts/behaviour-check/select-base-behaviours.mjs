import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = (message) => { throw new Error(`Pinned behaviour migration refused: ${message}`); };

// This is deliberately a single-manifest migration, not an app-controlled escape hatch.
export function validateMigration(record, { baseManifest, headManifest, headFiles, manifestPaths, baseManifestPaths }) {
  if (sha256(baseManifest) !== record.baseManifestSha256) fail("base manifest hash differs");
  if (baseManifestPaths.length !== 1 || baseManifestPaths[0] !== record.manifest) fail("base manifest inventory differs");
  if (manifestPaths.length !== 1 || manifestPaths[0] !== record.manifest) fail("manifest inventory differs");
  for (const [file, hash] of Object.entries(record.replacementFiles)) {
    if (!headFiles[file] || sha256(headFiles[file]) !== hash) fail(`replacement hash differs: ${file}`);
  }
  if (!record.replacementFiles[record.manifest] || sha256(headManifest) !== record.replacementFiles[record.manifest]) {
    fail("replacement manifest is not pinned");
  }
  const before = JSON.parse(baseManifest);
  const after = JSON.parse(headManifest);
  const screen = path.posix.normalize(path.posix.join(path.posix.dirname(record.manifest), after.screen));
  if (screen.startsWith("../") || path.posix.isAbsolute(screen) || !record.replacementFiles[screen]) fail("screen source is not pinned");
  const oldIds = before.lines.map((line) => line.id);
  const newIds = after.lines.map((line) => line.id);
  if (new Set(oldIds).size !== oldIds.length || new Set(newIds).size !== newIds.length) fail("duplicate behaviour IDs");
  const mapped = Object.keys(record.obligations);
  if (mapped.length !== oldIds.length || oldIds.some((id) => !Object.hasOwn(record.obligations, id))) fail("not every base obligation is mapped");
  const targets = Object.values(record.obligations);
  if (new Set(targets).size !== targets.length || targets.some((id) => !newIds.includes(id))) fail("obligation was deleted or merged with another");
  for (const line of before.lines) {
    if (after.lines.find((candidate) => candidate.id === record.obligations[line.id]).kind !== line.kind) fail(`obligation kind changed: ${line.id}`);
  }
}

export function selectBaseBehaviours({ repository, baseSha, headSha, app, baseTree }, records) {
  const matching = records.filter((record) => record.repository === repository && record.baseSha === baseSha);
  if (matching.length === 0) return path.join(baseTree, "behaviours");
  if (matching.length !== 1) fail("ambiguous trusted records");
  const record = matching[0];
  if (headSha !== record.replacementSha) fail("replacement commit differs");
  const git = (...args) => execFileSync("git", ["-C", app, ...args], { maxBuffer: 8 * 1024 * 1024 });
  const manifestsAt = (sha) => git("ls-tree", "-r", "--name-only", sha, "--", "behaviours").toString().trim().split("\n")
    .filter((file) => file.endsWith(".behaviours.json"));
  const headFiles = {};
  for (const file of Object.keys(record.replacementFiles)) {
    if (path.posix.normalize(file) !== file || file.startsWith("../") || path.posix.isAbsolute(file)) fail("invalid pinned path");
    const committed = git("show", `${headSha}:${file}`);
    const present = readFileSync(path.join(app, file));
    if (!committed.equals(present)) fail(`checkout differs from replacement commit: ${file}`);
    headFiles[file] = present;
  }
  validateMigration(record, {
    baseManifest: git("show", `${baseSha}:${record.manifest}`),
    headManifest: headFiles[record.manifest], headFiles,
    manifestPaths: manifestsAt(headSha), baseManifestPaths: manifestsAt(baseSha),
  });
  console.error(`Approved pinned migration ${record.id}: all ${Object.keys(record.obligations).length} base obligations run through the replacement manifest; runtime and coverage gates remain mandatory.`);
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
