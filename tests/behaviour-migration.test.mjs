import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import test from "node:test";
import { selectBaseBehaviours, validateMigration } from "../scripts/behaviour-check/select-base-behaviours.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const FIRST = "behaviours/screen.behaviours.json";
const SECOND = "behaviours/second.behaviours.json";
const UNSTEADY = "behaviours/unsteady-lines.json";
const list = (screen, lines) => JSON.stringify({ screen, lines });
const line = (id, kind = "action") => ({ id, kind });

// One named list, one list that must stay as it is, and one file that is not a list.
function fixture() {
  const baseFolder = {
    [FIRST]: list("../Screen.jsx", [line("old-navigation"), line("preserved", "state")]),
    [SECOND]: list("../Second.jsx", [line("second-old"), line("second-kept", "keyboard")]),
    [UNSTEADY]: '{"schemaVersion":1,"lines":[]}',
  };
  const headFolder = { ...baseFolder, [FIRST]: list("../Screen.jsx", [line("new-navigation"), line("preserved", "state"), line("new-feature")]) };
  const headFiles = { [FIRST]: headFolder[FIRST], "Screen.jsx": "source" };
  const record = {
    lists: { [FIRST]: { baseSha256: hash(baseFolder[FIRST]), obligations: { "old-navigation": "new-navigation", preserved: "preserved" } } },
    replacementFiles: Object.fromEntries(Object.entries(headFiles).map(([file, value]) => [file, hash(value)])),
  };
  return { record, input: { baseFolder, headFolder, headFiles } };
}

// The head changes the second list too, and the record names it.
function nameSecond({ record, input }) {
  const after = list("../Second.jsx", [line("second-new"), line("second-kept", "keyboard")]);
  input.headFolder[SECOND] = input.headFiles[SECOND] = after;
  input.headFiles["Second.jsx"] = "second source";
  for (const file of [SECOND, "Second.jsx"]) record.replacementFiles[file] = hash(input.headFiles[file]);
  record.lists[SECOND] = { baseSha256: hash(input.baseFolder[SECOND]), obligations: { "second-old": "second-new", "second-kept": "second-kept" } };
  return { record, input };
}

// Writes a head list and pins it, so a case reaches the rule after the hash rules.
function repin({ record, input }, file, value) {
  input.headFolder[file] = input.headFiles[file] = value;
  record.replacementFiles[file] = hash(value);
}

test("explicit one-to-one migration preserves old obligations and permits added behaviors", () => {
  const { record, input } = fixture();
  assert.doesNotThrow(() => validateMigration(record, input));
});

test("a record can name two lists", () => {
  const { record, input } = nameSecond(fixture());
  assert.doesNotThrow(() => validateMigration(record, input));
});

const first = (record) => record.lists[FIRST].obligations;
for (const [name, reason, alter] of [
  ["changed base", /base list hash differs/, (_record, input) => { input.baseFolder[FIRST] += " "; }],
  ["changed replacement manifest", /replacement hash differs/, (_record, input) => { input.headFiles[FIRST] += " "; }],
  ["head list that is not the pinned one", /replacement list is not pinned/, (_record, input) => { input.headFolder[FIRST] += " "; }],
  ["changed screen source", /replacement hash differs: Screen.jsx/, (_record, input) => { input.headFiles["Screen.jsx"] = "other"; }],
  ["unmapped base behavior", /not every base obligation is mapped/, (record) => { delete first(record).preserved; }],
  ["deleted behavior", /deleted or merged/, (record) => { first(record).preserved = "missing"; }],
  ["merged obligations", /deleted or merged/, (record) => { first(record).preserved = "new-navigation"; }],
  ["invented old obligation", /not every base obligation is mapped/, (record) => { first(record).extra = "new-feature"; }],
  ["changed kind", /kind changed: preserved/, (record, input) => { repin({ record, input }, FIRST, list("../Screen.jsx", [line("new-navigation"), line("preserved")])); }],
  ["duplicate line IDs", /duplicate behaviour IDs/, (record, input) => { repin({ record, input }, FIRST, list("../Screen.jsx", [line("new-navigation"), line("preserved", "state"), line("preserved", "state")])); }],
  ["omitted original manifest", /the head removes behaviours\/other/, (_record, input) => { input.baseFolder["behaviours/other.behaviours.json"] = "{}"; }],
  ["unapproved manifest", /the head adds behaviours\/extra/, (_record, input) => { input.headFolder["behaviours/extra.behaviours.json"] = "{}"; }],
  ["added list named behaviours.json in a subfolder", /the head adds/, (_record, input) => { input.headFolder["behaviours/sub/behaviours.json"] = "{}"; }],
  ["added file that is not a list", /the head adds/, (_record, input) => { input.headFolder["behaviours/notes.json"] = "{}"; }],
  ["removed unnamed list", /the head removes/, (_record, input) => { delete input.headFolder[SECOND]; }],
  ["removed named list", /the head removes/, (_record, input) => { delete input.headFolder[FIRST]; }],
  ["unnamed list changed by one byte", /not a named list: behaviours\/second/, (_record, input) => { input.headFolder[SECOND] += " "; }],
  ["changed unsteady-lines file", /not a named list: behaviours\/unsteady/, (_record, input) => { input.headFolder[UNSTEADY] += " "; }],
  ["removed unsteady-lines file", /the head removes/, (_record, input) => { delete input.headFolder[UNSTEADY]; }],
  ["record with no named list", /no list is named/, (record) => { record.lists = {}; }],
  ["record in the old shape", /no list is named/, (record) => {
    Object.assign(record, { manifest: FIRST, baseManifestSha256: record.lists[FIRST].baseSha256, obligations: first(record) });
    delete record.lists;
  }],
  ["named list that did not change", /named list did not change: behaviours\/second/, (record, input) => {
    record.replacementFiles[SECOND] = hash(input.headFolder[SECOND]);
    record.replacementFiles["Second.jsx"] = hash("second source");
    input.headFiles[SECOND] = input.headFolder[SECOND];
    input.headFiles["Second.jsx"] = "second source";
    record.lists[SECOND] = { baseSha256: hash(input.baseFolder[SECOND]), obligations: { "second-old": "second-old", "second-kept": "second-kept" } };
  }],
  ["naming a file that is not a list", /not a behaviour list/, (record, input) => {
    repin({ record, input }, UNSTEADY, '{"lines":[]}');
    record.lists[UNSTEADY] = { baseSha256: hash(input.baseFolder[UNSTEADY]), obligations: {} };
  }],
  ["naming a list that the base does not have", /named list is not in the base/, (record) => {
    record.lists["behaviours/ghost.behaviours.json"] = { baseSha256: hash(""), obligations: {} };
  }],
  ["unpinned screen", /screen source is not pinned/, (record) => { delete record.replacementFiles["Screen.jsx"]; }],
  ["unpinned manifest", /replacement list is not pinned/, (record) => { delete record.replacementFiles[FIRST]; }],
  ["screen outside the repository", /screen source is not pinned/, (record, input) => { repin({ record, input }, FIRST, list("../../Screen.jsx", [line("new-navigation"), line("preserved", "state")])); }],
]) {
  test(`refuses ${name}`, () => {
    const { record, input } = fixture(); alter(record, input);
    assert.throws(() => validateMigration(record, input), (error) => /^Pinned behaviour migration refused: /.test(error.message) && reason.test(error.message));
  });
}

for (const [name, reason, alter] of [
  ["a line mapped into another list", /deleted or merged/, (record) => { record.lists[SECOND].obligations["second-old"] = "new-feature"; }],
  ["an unmapped line in the second list", /not every base obligation is mapped/, (record) => { delete record.lists[SECOND].obligations["second-kept"]; }],
  ["a wrong base hash on the second list", /base list hash differs: behaviours\/second/, (record) => { record.lists[SECOND].baseSha256 = hash("other"); }],
  ["an unpinned screen on the second list", /screen source is not pinned/, (record) => { delete record.replacementFiles["Second.jsx"]; }],
]) {
  test(`with two named lists, refuses ${name}`, () => {
    const { record, input } = nameSecond(fixture()); alter(record);
    assert.throws(() => validateMigration(record, input), reason);
  });
}

test("every shipped record names its lists and pins each one", () => {
  const records = JSON.parse(readFileSync(new URL("../scripts/behaviour-check/approved-migrations.json", import.meta.url), "utf8"));
  for (const record of records) {
    assert.deepEqual(Object.keys(record).sort(), ["baseSha", "id", "lists", "reason", "replacementFiles", "replacementSha", "repository"]);
    for (const [file, entry] of Object.entries(record.lists)) {
      assert.deepEqual(Object.keys(entry).sort(), ["baseSha256", "obligations"]);
      assert.ok(record.replacementFiles[file], file);
    }
  }
});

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


// A real repository: the fixture base, then the fixture head, with the record for that pair.
function repository(alterHead = () => {}) {
  const app = mkdtempSync(path.join(tmpdir(), "behaviour-migration-git-"));
  const git = (...args) => execFileSync("git", ["-C", app, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (files) => { for (const [file, value] of Object.entries(files)) writeFileSync(path.join(app, file), value); };
  const commit = (message) => { git("add", "-A"); git("commit", "-m", message); return git("rev-parse", "HEAD"); };
  git("init", "--initial-branch=main");
  git("config", "user.name", "Migration fixture"); git("config", "user.email", "fixture@example.test");
  const { record, input } = fixture();
  mkdirSync(path.join(app, "behaviours"));
  write({ ...input.baseFolder, "Screen.jsx": "original source" });
  record.baseSha = commit("fixture base");
  write({ ...input.headFolder, ...input.headFiles });
  alterHead({ app, write });
  record.replacementSha = commit("fixture replacement"); record.repository = "approved/app"; record.id = "test";
  const options = { repository: record.repository, baseSha: record.baseSha, headSha: record.replacementSha, app, baseTree: "/base" };
  return { app, write, run: () => selectBaseBehaviours(options, [record]) };
}

test("selector verifies committed pins and refuses a dirty replacement checkout", () => {
  const { app, write, run } = repository();
  assert.equal(run(), path.join(app, "behaviours"));
  write({ "Screen.jsx": "unapproved edit" });
  assert.throws(run, /checkout differs from replacement commit: Screen.jsx/);
});

for (const [name, dirty] of [
  ["an edited unnamed list", ({ write }) => write({ [SECOND]: "{}" })],
  ["an edited unsteady-lines file", ({ write }) => write({ [UNSTEADY]: "{}" })],
  ["a list that is not committed", ({ write }) => write({ "behaviours/extra.behaviours.json": "{}" })],
  ["a missing unnamed list", ({ app }) => rmSync(path.join(app, SECOND))],
  ["a link in place of a list", ({ app }) => { rmSync(path.join(app, SECOND)); symlinkSync("screen.behaviours.json", path.join(app, SECOND)); }],
]) {
  test(`selector refuses a checkout with ${name}`, () => {
    const built = repository();
    dirty(built);
    assert.throws(built.run, /checkout differs from replacement commit/);
  });
}

for (const [name, reason, alterHead] of [
  ["a committed change to an unnamed list", /not a named list: behaviours\/second/, ({ app }) => appendFileSync(path.join(app, SECOND), " ")],
  ["a committed list with a name that git quotes", /the head adds/, ({ write }) => write({ "behaviours/caf\u00e9.behaviours.json": "{}" })],
  ["a committed link in the behaviours folder", /not a plain file/, ({ app }) => symlinkSync("screen.behaviours.json", path.join(app, "behaviours/link.behaviours.json"))],
  ["a list made executable", /not a plain file/, ({ app }) => chmodSync(path.join(app, SECOND), 0o755)],
]) {
  test(`selector refuses ${name}`, () => {
    assert.throws(repository(alterHead).run, reason);
  });
}
