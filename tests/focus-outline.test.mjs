import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { templateSample } from "./helpers/template-sample.mjs";

// Daniel, 2026-12-02: no generated control may show Chrome's default focus ring.
// Focus is painted by the catalog (it mirrors hover); the browser outline is always off.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const templates = path.join(root, "templates");
const fixtures = path.join(root, "tests", "fixtures", "templates");

function focusRules(css) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .filter(([, selector]) => selector.includes(":focus-visible") || selector.includes('[data-state="focus"]'));
}

test("every generated focus rule turns off the browser's default focus outline", async () => {
  const recipes = JSON.parse(await readFile(path.join(fixtures, "recipes.json.fixture"), "utf8"));
  const variable = (reference) => `var(--fixture-${reference.slice(1, -1).replaceAll(".", "-")})`;
  const buttonPart = { entry: recipes.button.name, name: recipes.button.name, componentName: recipes.button.componentName };
  let checked = 0;
  for (const file of (await readdir(templates)).filter((name) => name.endsWith(".mjs"))) {
    const kind = file.replace(/\.mjs$/u, "");
    const recipe = templateSample(kind, recipes);
    const template = await import(pathToFileURL(path.join(templates, file)).href);
    const rendered = template.render({ ...recipe, node: {}, parts: kind === "button" || kind === "input" ? [] : [buttonPart], variable });
    for (const [, selector, body] of focusRules(rendered.css)) {
      checked += 1;
      assert.match(body, /^\s*outline: none;$/mu, `${kind}: focus rule leaves Chrome's default ring on: ${selector.trim()}`);
    }
  }
  assert.ok(checked > 0, "no focus rules were found, so nothing was checked");
});
