import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import test from "node:test";
import { selectBaseBehaviours, validateMigration } from "../scripts/behaviour-check/select-base-behaviours.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
function fixture() {
  const manifest = "behaviours/screen.behaviours.json";
  const baseManifest = JSON.stringify({ screen: "../Screen.jsx", lines: [{ id: "old-navigation", kind: "action" }, { id: "preserved", kind: "state" }] });
  const headManifest = JSON.stringify({ screen: "../Screen.jsx", lines: [{ id: "new-navigation", kind: "action" }, { id: "preserved", kind: "state" }, { id: "new-feature", kind: "action" }] });
  const headFiles = { [manifest]: headManifest, "Screen.jsx": "source" };
  const record = { manifest, baseManifestSha256: hash(baseManifest), replacementFiles: Object.fromEntries(Object.entries(headFiles).map(([file, value]) => [file, hash(value)])), obligations: { "old-navigation": "new-navigation", preserved: "preserved" } };
  return { record, input: { baseManifest, headManifest, headFiles, manifestPaths: [manifest], baseManifestPaths: [manifest] } };
}

test("explicit one-to-one migration preserves old obligations and permits added behaviors", () => {
  const { record, input } = fixture();
  assert.doesNotThrow(() => validateMigration(record, input));
});
for (const [name, alter] of [
  ["changed base", (_record, input) => { input.baseManifest += " "; }],
  ["changed replacement manifest", (_record, input) => { input.headManifest += " "; }],
  ["changed screen source", (_record, input) => { input.headFiles["Screen.jsx"] = "other"; }],
  ["unmapped base behavior", (record) => { delete record.obligations.preserved; }],
  ["deleted behavior", (record) => { record.obligations.preserved = "missing"; }],
  ["merged obligations", (record) => { record.obligations.preserved = "new-navigation"; }],
  ["invented old obligation", (record) => { record.obligations.extra = "new-feature"; }],
  ["omitted original manifest", (_record, input) => { input.baseManifestPaths.push("behaviours/other.behaviours.json"); }],
  ["unapproved manifest", (_record, input) => { input.manifestPaths.push("behaviours/extra.behaviours.json"); }],
  ["unpinned screen", (record) => { delete record.replacementFiles["Screen.jsx"]; }],
  ["unpinned manifest", (record) => { delete record.replacementFiles[record.manifest]; }],
]) {
  test(`refuses ${name}`, () => {
    const { record, input } = fixture(); alter(record, input);
    assert.throws(() => validateMigration(record, input), /Pinned behaviour migration refused/);
  });
}

test("ordinary base protection resumes for other repositories or subsequent bases", () => {
  const records = [{ repository: "approved/app", baseSha: "base", replacementSha: "head" }];
  for (const input of [{ repository: "another/app", baseSha: "base" }, { repository: "approved/app", baseSha: "merged" }]) {
    assert.equal(selectBaseBehaviours({ ...input, baseTree: "/base", app: "/head", headSha: "head" }, records), "/base/behaviours");
  }
});

test("refuses a different replacement commit even if it claims the approved base", () => {
  assert.throws(() => selectBaseBehaviours({ repository: "approved/app", baseSha: "base", headSha: "other" }, [{ repository: "approved/app", baseSha: "base", replacementSha: "head" }]), /replacement commit differs/);
});

test("workflow runs strict head and selected base checks and fails on selector error", () => {
  const workflow = readFileSync(new URL("../.github/workflows/caelos-checks.yml", import.meta.url), "utf8");
  assert.match(workflow, /check head "\$GITHUB_WORKSPACE\/app\/behaviours"/);
  assert.match(workflow, /if ! base_behaviours=\$\(node [\s\S]*?exit 1/);
  assert.match(workflow, /check base "\$base_behaviours" \|\|/);
});


test("selector verifies committed pins and refuses a dirty replacement checkout", () => {
  const app = mkdtempSync(path.join(tmpdir(), "behaviour-migration-git-"));
  const git = (...args) => execFileSync("git", ["-C", app, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "--initial-branch=main");
  git("config", "user.name", "Migration fixture"); git("config", "user.email", "fixture@example.test");
  const { record, input } = fixture();
  mkdirSync(path.join(app, "behaviours"));
  writeFileSync(path.join(app, record.manifest), input.baseManifest);
  writeFileSync(path.join(app, "Screen.jsx"), "original source");
  git("add", "."); git("commit", "-m", "fixture base");
  record.baseSha = git("rev-parse", "HEAD");
  for (const [file, value] of Object.entries(input.headFiles)) writeFileSync(path.join(app, file), value);
  git("add", "."); git("commit", "-m", "fixture replacement");
  record.replacementSha = git("rev-parse", "HEAD"); record.repository = "approved/app"; record.id = "test";
  const options = { repository: record.repository, baseSha: record.baseSha, headSha: record.replacementSha, app, baseTree: "/base" };
  assert.equal(selectBaseBehaviours(options, [record]), path.join(app, "behaviours"));
  writeFileSync(path.join(app, "Screen.jsx"), "unapproved edit");
  assert.throws(() => selectBaseBehaviours(options, [record]), /checkout differs from replacement commit/);
});
