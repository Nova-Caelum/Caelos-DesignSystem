import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chainSteps, validateChain } from "../atelier-engine/lib/chain.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = path.join(root, "tests/fixtures/engine-contracts");

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), "utf8"));
}

function equalJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function validate(schema, value, location = "$", rootSchema = schema) {
  if (schema.$ref) {
    assert.match(schema.$ref, /^#\//, "only local schema references are supported");
    const target = schema.$ref
      .slice(2)
      .split("/")
      .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
      .reduce((current, part) => current[part], rootSchema);
    return validate(target, value, location, rootSchema);
  }

  const errors = [];
  if (schema.oneOf) {
    const results = schema.oneOf.map((branch) =>
      validate(branch, value, location, rootSchema),
    );
    const passing = results.filter((errors) => errors.length === 0);
    if (passing.length !== 1) {
      errors.push(
        `${location} must match exactly one allowed shape`,
        ...results.flat(),
      );
    }
  }

  if (Object.hasOwn(schema, "const") && !equalJson(value, schema.const)) {
    errors.push(`${location} must equal ${JSON.stringify(schema.const)}`);
  }
  if (schema.enum && !schema.enum.some((item) => equalJson(value, item))) {
    errors.push(`${location} must be one of ${schema.enum.map(JSON.stringify).join(", ")}`);
  }

  const hasObjectKeywords = schema.type === undefined
    && (schema.properties || schema.required || schema.additionalProperties !== undefined);
  if (schema.type === "object" || hasObjectKeywords) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return [...errors, `${location} must be an object`];
    }
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) errors.push(`${location}.${name} is required`);
    }
    for (const [name, item] of Object.entries(value)) {
      const propertySchema = schema.properties?.[name];
      if (!propertySchema && schema.additionalProperties === false) {
        errors.push(`${location}.${name} is not allowed`);
      } else if (propertySchema) {
        errors.push(...validate(propertySchema, item, `${location}.${name}`, rootSchema));
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        errors.push(...validate(schema.additionalProperties, item, `${location}.${name}`, rootSchema));
      }
    }
    if (schema.propertyNames) {
      for (const name of Object.keys(value)) {
        errors.push(...validate(schema.propertyNames, name, `${location}.${name}`, rootSchema));
      }
    }
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) {
      errors.push(`${location} must have at least ${schema.minProperties} properties`);
    }
    if (schema["x-caelos-unique-step-names"] === true && Array.isArray(value.steps)) {
      const names = value.steps.map((step) => step.step);
      if (new Set(names).size !== names.length) errors.push(`${location}.steps has duplicate step names`);
    }
  } else if (schema.type === "array") {
    if (!Array.isArray(value)) return [...errors, `${location} must be an array`];
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${location} must contain at least ${schema.minItems} items`);
    }
    if (schema.uniqueItems && new Set(value.map(JSON.stringify)).size !== value.length) {
      errors.push(`${location} must contain unique items`);
    }
    if (schema.items) {
      value.forEach((item, index) => {
        errors.push(...validate(schema.items, item, `${location}[${index}]`, rootSchema));
      });
    }
  } else if (schema.type === "string") {
    if (typeof value !== "string") return [...errors, `${location} must be a string`];
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${location} must contain at least ${schema.minLength} characters`);
    }
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) {
      errors.push(`${location} does not match ${schema.pattern}`);
    }
  } else if (schema.type === "integer") {
    if (!Number.isInteger(value)) return [...errors, `${location} must be an integer`];
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${location} is below minimum`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${location} is above maximum`);
  } else if (schema.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
    errors.push(`${location} must be a number`);
  } else if (schema.type === "boolean" && typeof value !== "boolean") {
    errors.push(`${location} must be a boolean`);
  } else if (schema.type === "null" && value !== null) {
    errors.push(`${location} must be null`);
  }
  return errors;
}

const contractCases = [
  ["craft", "triggers"],
  ["match", "confidence"],
  ["integrate", "rawColor"],
  ["assemble", "source"],
];

test("each contract accepts its good fixture and refuses its bad fixture by field", async (t) => {
  for (const [name, badField] of contractCases) {
    await t.test(name, () => {
      const schema = readJson(`atelier-engine/contracts/${name}.schema.json`);
      const good = readJson(`tests/fixtures/engine-contracts/${name}/good.json`);
      const bad = readJson(`tests/fixtures/engine-contracts/${name}/bad.json`);
      assert.deepEqual(validate(schema, good), []);
      const errors = validate(schema, bad);
      assert.ok(errors.length > 0, `${name} bad fixture unexpectedly passed`);
      assert.match(errors.join("\n"), new RegExp(badField, "u"));
    });
  }
});

test("integrate accepts complete-existing and empty results", async (t) => {
  const schema = readJson("atelier-engine/contracts/integrate.schema.json");
  for (const name of ["good-complete-existing", "good-empty"]) {
    await t.test(name, () => {
      const fixture = readJson(`tests/fixtures/engine-contracts/integrate/${name}.json`);
      assert.deepEqual(validate(schema, fixture), []);
    });
  }
});

test("integrate refuses incomplete or invalid draft metadata", async (t) => {
  const schema = readJson("atelier-engine/contracts/integrate.schema.json");
  const cases = [
    ["bad-gap-fill-missing", "gapFill"],
    ["bad-drafted-by-missing", "draftedBy"],
    ["bad-lifecycle-promoted", "lifecycle"],
    ["bad-gap-fill-value", "gapFill"],
  ];
  for (const [name, field] of cases) {
    await t.test(name, () => {
      const fixture = readJson(`tests/fixtures/engine-contracts/integrate/${name}.json`);
      const errors = validate(schema, fixture);
      assert.ok(errors.length > 0, `${name} unexpectedly passed`);
      assert.match(errors.join("\n"), new RegExp(field, "u"));
    });
  }
  assert.ok(schema.$defs.recipe.properties.gapFill.enum.includes("placeholder"));
});

test("integrate refuses nearest fill in gaps and recipes", () => {
  const schema = readJson("atelier-engine/contracts/integrate.schema.json");
  const fixture = readJson("tests/fixtures/engine-contracts/integrate/good.json");
  const nearestGap = structuredClone(fixture);
  nearestGap.gaps[0].gapFill = "nearest";
  const nearestRecipe = structuredClone(fixture);
  nearestRecipe.drafts[0].recipe.gapFill = "nearest";

  assert.match(validate(schema, nearestGap).join("\n"), /gaps\[0\]\.gapFill/u);
  assert.match(validate(schema, nearestRecipe).join("\n"), /recipe\.gapFill/u);
});

test("integrate requires identifier layer and content names", () => {
  const schema = readJson("atelier-engine/contracts/integrate.schema.json");
  const fixture = readJson("tests/fixtures/engine-contracts/integrate/good.json");
  const proseLayer = structuredClone(fixture);
  proseLayer.drafts[0].recipe.layerOrder = ["status icon"];
  const identifierLayer = structuredClone(fixture);
  identifierLayer.drafts[0].recipe.layerOrder = ["status-icon"];
  const proseContent = structuredClone(fixture);
  proseContent.drafts[0].recipe.contents = { "status icon": ["status icon"] };
  const identifierContent = structuredClone(fixture);
  identifierContent.drafts[0].recipe.contents = { "status-icon": ["status-icon"] };

  assert.match(validate(schema, proseLayer).join("\n"), /layerOrder\[0\]/u);
  assert.deepEqual(validate(schema, identifierLayer), []);
  assert.match(validate(schema, proseContent).join("\n"), /contents\.status icon/u);
  assert.deepEqual(validate(schema, identifierContent), []);
});

test("craft permits a plain wireframe container", () => {
  const schema = readJson("atelier-engine/contracts/craft.schema.json");
  assert.ok(schema.properties.container.enum.includes("plain"));
});

function withoutCaelosMarkers(value) {
  if (Array.isArray(value)) return value.map(withoutCaelosMarkers);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.startsWith("x-caelos-"))
      .map(([key, item]) => [key, withoutCaelosMarkers(item)]),
  );
}

function namedConstraints(schema) {
  const clean = withoutCaelosMarkers(schema);
  return Object.fromEntries(
    ["type", "enum", "items", "required"]
      .filter((keyword) => Object.hasOwn(clean, keyword))
      .map((keyword) => [keyword, clean[keyword]]),
  );
}

test("integrate recipe fields and named constraints match the recipe schema", () => {
  const integrate = readJson("atelier-engine/contracts/integrate.schema.json");
  const recipe = readJson("token_catalog/recipe.schema.json");
  const integrateProperties = integrate.$defs.recipe.properties;
  assert.deepEqual(
    Object.keys(recipe.properties).filter((name) => !Object.hasOwn(integrateProperties, name)),
    [],
  );
  for (const [name, propertySchema] of Object.entries(recipe.properties)) {
    if (name === "lifecycle") continue;
    const expected = namedConstraints(propertySchema);
    if (name === "gapFill") expected.enum = ["reference", "placeholder"];
    if (name === "layerOrder") expected.items = { "$ref": "#/$defs/identifier" };
    assert.deepEqual(
      namedConstraints(integrateProperties[name]),
      expected,
      `integrate recipe constraints drifted for ${name}`,
    );
  }
  assert.deepEqual(integrateProperties.lifecycle, { const: "draft" });
});

test("integrate recipe schema accepts every template required field", async () => {
  const integrate = readJson("atelier-engine/contracts/integrate.schema.json");
  const recipeFields = new Set(Object.keys(integrate.$defs.recipe.properties));
  const templateFiles = readdirSync(path.join(root, "templates"))
    .filter((name) => name.endsWith(".mjs"))
    .sort();
  for (const file of templateFiles) {
    const template = await import(pathToFileURL(path.join(root, "templates", file)).href);
    for (const requiredField of template.requiredFields) {
      assert.ok(
        recipeFields.has(requiredField.split(".")[0]),
        `${file} requires ${requiredField}, but Integrate's recipe schema cannot supply it`,
      );
    }
  }
});

test("integrate instructions preserve gap and draft rules", () => {
  const instructions = readFileSync(path.join(root, "atelier-engine/contracts/integrate.instructions.md"), "utf8");
  assert.match(instructions, /reference value[^\n]*draft/iu);
  assert.doesNotMatch(instructions, /nearest/iu);
  assert.match(instructions, /marked placeholder/iu);
  assert.match(instructions, /never stop/iu);
  assert.match(instructions, /two drafts/iu);
  assert.match(instructions, /existing entry/iu);
  assert.match(instructions, /lifecycle[^\n]*draft/iu);
  assert.match(instructions, /draftedBy[^\n]*job id/iu);
  assert.match(instructions, /gapFill/iu);
  assert.match(instructions, /do not (?:write|create)[^\n]*template/iu);
  assert.match(instructions, /empty Match result[^\n]*no entries[^\n]*stops/iu);
  assert.match(instructions, /recipe-requirements\.json/iu);
  assert.match(instructions, /every missing required field/iu);
  assert.match(instructions, /Set `kind` only when every required field/iu);
  assert.match(instructions, /leave `kind` out[^\n]*record the gap/iu);
  assert.ok(instructions.includes('Take every `kind` from `kind-decisions.json`: a need decided `reuse <kind>` takes that kind; a need decided `new <kind>` or `extend <template>` takes it only if `template-land.json` lists it under `landed`. Any other need gets no `kind` and a gap with `neededKind`. Never choose a kind yourself.'));
});

const chainOrders = {
  apply: ["craft", "match", "diagnose", "observe", "classify", "kind-gate", "template", "template-land", "integrate", "generate", "assemble", "count-handlers", "land", "verify-diff", "finish"],
  "apply-try": ["craft", "match", "diagnose", "observe", "classify", "kind-gate", "template", "template-land", "integrate", "generate", "assemble", "count-handlers", "land", "verify-diff"],
  expand: ["craft", "match", "diagnose", "kind-gate", "template", "template-land", "integrate", "generate", "finish"],
  assemble: ["match", "diagnose", "kind-gate", "template", "template-land", "integrate", "generate", "copy-contract-kit", "assemble", "count-handlers", "finish"],
  creative: ["craft", "match", "diagnose", "kind-gate", "template", "template-land", "integrate", "generate", "assemble", "count-handlers", "finish"],
  "creative-try": ["craft", "match", "diagnose", "kind-gate", "template", "template-land", "integrate", "generate", "assemble", "count-handlers", "land"],
};
// With job.json "generator": "openeasel", Integrate runs before generation.
const openeaselOrders = {
  apply: ["craft", "match", "diagnose", "observe", "classify", "kind-gate", "integrate", "openeasel-request", "template", "template-land", "generate", "assemble", "count-handlers", "land", "verify-diff", "finish"],
  "apply-try": ["craft", "match", "diagnose", "observe", "classify", "kind-gate", "integrate", "openeasel-request", "template", "template-land", "generate", "assemble", "count-handlers", "land", "verify-diff"],
};

test("every chain validates and each job chain has its required order", async (t) => {
  const names = readdirSync(path.join(root, "atelier-engine/chains"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".chain.json"))
    .map((entry) => entry.name.replace(/\.chain\.json$/u, ""))
    .sort();
  for (const name of names) {
    await t.test(name, () => {
      const chain = readJson(`atelier-engine/chains/${name}.chain.json`);
      assert.doesNotThrow(() => validateChain(chain, `chain ${name}`));
      assert.deepEqual(validate(readJson("atelier-engine/chain.schema.json"), chain), [], `chain ${name} must satisfy atelier-engine/chain.schema.json`);
      if (chainOrders[name]) {
        assert.deepEqual(chainSteps(chain, "templates").map((step) => step.step), chainOrders[name]);
      }
      if (openeaselOrders[name]) {
        assert.deepEqual(chainSteps(chain, "openeasel").map((step) => step.step), openeaselOrders[name]);
      }
    });
  }
  assert.deepEqual(
    Object.keys(chainOrders).filter((name) => !names.includes(name)),
    [],
    "a required job chain is missing",
  );
});

test("every model step is bound to its contract", () => {
  const modelSteps = new Set(["craft", "match", "template", "integrate", "assemble"]);
  let count = 0;
  for (const name of Object.keys(chainOrders)) {
    const chain = readJson(`atelier-engine/chains/${name}.chain.json`);
    for (const step of chain.steps.filter((row) => modelSteps.has(row.step))) {
      count += 1;
      assert.deepEqual(
        {
          kind: step.kind,
          instructions: step.instructions,
          schema: step.schema,
          script: step.script,
        },
        {
          kind: "model",
          instructions: `atelier-engine/contracts/${step.step}.instructions.md`,
          schema: `atelier-engine/contracts/${step.step}.schema.json`,
          script: undefined,
        },
        `${name}:${step.step} is not bound to its contract`,
      );
    }
  }
  assert.equal(count, 28);
});

test("every kind gate feeds template landing and Integrate", () => {
  for (const name of Object.keys(chainOrders)) {
    const chain = readJson(`atelier-engine/chains/${name}.chain.json`);
    const gateIndex = chain.steps.findIndex((step) => step.step === "kind-gate");
    const template = chain.steps[gateIndex + 1];
    const templateLand = chain.steps[gateIndex + 2];
    const integrate = chain.steps[gateIndex + 3];
    assert.deepEqual(template.inputs, ["kind-decisions.json", "kind-matches.json", "wireframe.json", "reference"]);
    assert.deepEqual(template.outputs, ["template-drafts.json"]);
    assert.equal(templateLand.kind, "script");
    assert.deepEqual(templateLand.inputs, ["template-drafts.json"]);
    assert.deepEqual(templateLand.outputs, ["template-land.json"]);
    assert.ok(integrate.inputs.includes("kind-decisions.json"));
    assert.ok(integrate.inputs.includes("template-land.json"));
  }
});

test("every chain with Generate and Assemble gives Generate both mapping inputs", () => {
  for (const name of Object.keys(chainOrders)) {
    const chain = readJson(`atelier-engine/chains/${name}.chain.json`);
    if (!chain.steps.some((step) => step.step === "assemble")) continue;
    const generate = chain.steps.find((step) => step.step === "generate");
    assert.ok(generate.inputs.includes("match.json"), `${name}:generate is missing match.json`);
    assert.ok(generate.inputs.includes("kind-decisions.json"), `${name}:generate is missing kind-decisions.json`);
  }
});

test("assemble instructions preserve mapped components and original app-kit markup", () => {
  const instructions = readFileSync(path.join(root, "atelier-engine/contracts/assemble.instructions.md"), "utf8");
  assert.match(instructions, /needComponents/iu);
  assert.match(instructions, /variant and props/iu);
  assert.match(instructions, /contentSlot[^\n]*visible content[^\n]*children/iu);
  assert.match(instructions, /never replace visible content with nothing/iu);
  assert.match(instructions, /native props/iu);
  assert.match(instructions, /kit-button[^\n]*variant/iu);
  assert.match(instructions, /kit-input/iu);
  assert.match(instructions, /kit-material-graph/iu);
  assert.match(instructions, /scripts\/design-system-enforcer-gate\/README\.md/iu);
  assert.match(instructions, /existing kit classes are not local paint/iu);
  assert.match(instructions, /keptMarkup/iu);
  assert.match(instructions, /dispositions\.json/iu);
  assert.match(instructions, /apply[^\n]*data-caelos-slot/iu);
  assert.match(instructions, /apply[^\n]*kit-button[^\n]*variant/iu);
  assert.match(instructions, /apply[^\n]*kit-input/iu);
  assert.match(instructions, /only (?:match|tokenize|fill)[^\n]*unchanged/iu);
  assert.match(instructions, /slotStylesheets[^\n]*one per entry/iu);
  assert.ok(instructions.includes('An apply-row element with no visible text (its name comes only from `aria-label` or a glyph) also gets `data-caelos-shape="icon"`.'));
  assert.ok(instructions.includes("Mark the need's own element, never a container of other marked elements."));
});

test("match instructions map width only for controls with no visible text", () => {
  const instructions = readFileSync(path.join(root, "atelier-engine/contracts/match.instructions.md"), "utf8");
  assert.ok(instructions.includes("Map `width` to a size role only for a control with no visible text."));
  assert.ok(instructions.includes("A labelled control's width is never mapped."));
});

test("assemble schema accepts one slot stylesheet per applied entry", () => {
  const schema = readJson("atelier-engine/contracts/assemble.schema.json");
  const fixture = readJson("tests/fixtures/engine-contracts/assemble/good.json");
  assert.deepEqual(validate(schema, fixture), []);
  assert.ok(schema.required.includes("slotStylesheets"));
  assert.equal(schema.properties.slotStylesheets.uniqueItems, true);
});

test("job-specific chain boundaries are explicit", () => {
  const apply = readJson("atelier-engine/chains/apply.chain.json");
  const expand = readJson("atelier-engine/chains/expand.chain.json");
  const assemble = readJson("atelier-engine/chains/assemble.chain.json");
  const creative = readJson("atelier-engine/chains/creative.chain.json");
  assert.equal(apply.steps.some((step) => step.inputs.includes("backend-contract")), false);
  assert.equal(expand.steps.some((step) => step.step === "assemble"), false);
  assert.deepEqual(assemble.steps[0].inputs, ["wireframe.json"]);
  assert.ok(assemble.steps.find((step) => step.step === "copy-contract-kit").inputs.includes("backend-contract"));
  assert.ok(creative.steps[0].inputs.includes("brief.md"));
});

test("every diagnose step receives the need signatures and behaviour observations", () => {
  for (const name of Object.keys(chainOrders)) {
    const chain = readJson(`atelier-engine/chains/${name}.chain.json`);
    const diagnose = chain.steps.find((step) => step.step === "diagnose");
    assert.deepEqual(
      diagnose.inputs,
      ["wireframe.json", "match.json", "behaviours.json"],
      `${name}:diagnose must receive its signature inputs`,
    );
  }
});

test("engine contains no internal workspace path", () => {
  const pattern = [
    ["Agent", "SecretBase"].join(""),
    ["Nova", "Caelum_Obs"].join(""),
  ].join("|");
  const result = spawnSync("grep", ["-rE", pattern, "atelier-engine/"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stdout || result.stderr);
});
