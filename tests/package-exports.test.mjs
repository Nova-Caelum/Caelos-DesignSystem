import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageJsonPath = resolve(root, "package.json");
const expectedExports = {
  "./components/desktop": "./generated/components/desktop/index.ts",
  "./components/mobile": "./generated/components/mobile/index.ts",
  "./icons": "./generated/icons/MainChatIcon.tsx",
  "./canvas": "./src/tier-2/canvas/canvas.tsx",
  "./canvas.css": "./src/tier-2/canvas/canvas.css",
  "./slots/*": "./generated/slots/*",
  "./tailwind-theme.css": "./generated/tailwind-theme.css",
  "./tokens.css": "./generated/tokens.css",
  "./surface-elevation.json": "./generated/surface-elevation.json",
  "./glyphs/*": "./assets/icons/authored/*",
};

function readPackageJson() {
  return JSON.parse(readFileSync(packageJsonPath, "utf8"));
}

function targetRoot(target) {
  return target.includes("*") ? target.slice(0, target.indexOf("*")) : target;
}

function packageFiles() {
  const packRoot = mkdtempSync(resolve(tmpdir(), "caelos-package-pack-"));
  const packageJson = {
    ...readPackageJson(),
    version: "0.0.0-test",
    scripts: {},
  };

  try {
    writeFileSync(resolve(packRoot, "package.json"), JSON.stringify(packageJson));
    cpSync(resolve(root, "generated"), resolve(packRoot, "generated"), { recursive: true });
    cpSync(resolve(root, "assets/icons/authored"), resolve(packRoot, "assets/icons/authored"), { recursive: true });
    for (const folder of ["assets/icons", "assets/brands"]) {
      mkdirSync(resolve(packRoot, folder), { recursive: true });
      for (const name of readdirSync(resolve(root, folder)).filter((name) => name === "NOTICE.md" || /^LICENSE-.*\.txt$/u.test(name))) {
        cpSync(resolve(root, folder, name), resolve(packRoot, folder, name));
      }
    }
    cpSync(resolve(root, "assets/icons/main-chat"), resolve(packRoot, "assets/icons/main-chat"), { recursive: true });
    cpSync(resolve(root, "src"), resolve(packRoot, "src"), { recursive: true });

    const output = execFileSync(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts"],
      {
        cwd: packRoot,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: resolve(packRoot, ".npm-cache") },
      },
    );
    return JSON.parse(output)[0].files.map(({ path }) => path);
  } finally {
    rmSync(packRoot, { force: true, recursive: true });
  }
}

test("every public export targets an existing package file", () => {
  const packageJson = readPackageJson();

  assert.deepEqual(packageJson.exports, expectedExports);
  for (const target of Object.values(packageJson.exports)) {
    assert.ok(target.startsWith("./"), `export target ${target} must start with ./ (Node package exports rule)`);
  }

  for (const target of Object.values(expectedExports)) {
    const absoluteTarget = resolve(root, targetRoot(target));
    assert.equal(relative(root, absoluteTarget).startsWith(".."), false);
    assert.equal(existsSync(absoluteTarget), true, `${target} must exist`);
  }
});

test("package files include all public export targets", () => {
  const packageJson = readPackageJson();

  assert.equal(packageJson.private, true);
  assert.ok(packageJson.files.includes("generated/"));
  assert.ok(packageJson.files.includes("assets/icons/main-chat/"));
  assert.ok(packageJson.files.includes("assets/icons/authored/"));
  assert.ok(packageJson.files.includes("src/tier-2/canvas/"));
});

test("npm pack includes every file that a built component imports, and that file's own imports", () => {
  const packedFiles = new Set(packageFiles());
  const wanted = [...packedFiles].filter((file) => file.startsWith("generated/components/") && /\.tsx?$/u.test(file));
  assert.ok(wanted.some((file) => file.endsWith("/AlertPermission.tsx")));
  const seen = new Set(wanted);
  for (const file of seen) {
    for (const [, name] of readFileSync(resolve(root, file), "utf8").matchAll(/^(?:import|export)\b[^;]*?['"](\.{1,2}\/[^'"]+)['"];/gmu)) {
      const target = relative(root, resolve(root, dirname(file), name));
      const found = [target, `${target}.ts`, `${target}.tsx`].find((path) => packedFiles.has(path));
      assert.ok(found, `${file} imports ${name}, which is not in the package`);
      if (/\.tsx?$/u.test(found)) seen.add(found);
    }
  }
  assert.ok(seen.has("src/behavior/message-box.ts"));
});

test("a git install runs no lifecycle script of the package", () => {
  const { scripts } = readPackageJson();

  // npm prepares a git dependency that has either a prepare or build script.
  for (const lifecycleScript of ["prepare", "build", "preinstall", "install", "postinstall", "prepack", "postpack"]) {
    assert.equal(scripts[lifecycleScript], undefined, `${lifecycleScript} must not be a package lifecycle script`);
  }
  assert.equal(scripts.hooks, "husky");
});

test("npm pack includes every public export target", () => {
  const packedFiles = packageFiles();
  assert.ok(packedFiles.includes("assets/icons/main-chat/main-chat.css"));
  for (const glyph of readdirSync(resolve(root, "assets/icons/authored"))) for (const profile of ["default", "comfortable"]) {
    assert.ok(packedFiles.includes(`assets/icons/authored/${glyph}/${profile}.svg`));
  }

  for (const folder of ["assets/icons", "assets/brands"]) {
    for (const name of readdirSync(resolve(root, folder)).filter((name) => name === "NOTICE.md" || /^LICENSE-.*\.txt$/u.test(name))) {
      assert.ok(packedFiles.includes(`${folder}/${name}`), `${folder}/${name} attribution must ship with artwork`);
    }
  }
  for (const target of new Set(Object.values(expectedExports))) {
    const packedPath = target.replace(/^\.\//, "");
    const packedRoot = targetRoot(packedPath);
    assert.ok(
      target.includes("*")
        ? packedFiles.some((file) => file.startsWith(packedRoot))
        : packedFiles.includes(packedPath),
      `${target} is missing from npm pack`,
    );
  }
});
