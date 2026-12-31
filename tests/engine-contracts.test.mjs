import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateChain } from "../atelier-engine/lib/chain.mjs";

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
  ["integrate", "card"],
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

test("integrate accepts an answer whose confidence is missing or out of range: the engine counts it as low", () => {
  const schema = readJson("atelier-engine/contracts/integrate.schema.json");
  const good = readJson("tests/fixtures/engine-contracts/integrate/good.json");
  for (const confidence of [undefined, null, "high", { score: 11, reason: "Sure.", unsure: [] }]) {
    const answer = structuredClone(good);
    if (confidence === undefined) delete answer.cards[0].confidence;
    else answer.cards[0].confidence = confidence;
    assert.deepEqual(validate(schema, answer), [], JSON.stringify(confidence));
  }
});

test("integrate refuses an answer without a card, and the older records", () => {
  const schema = readJson("atelier-engine/contracts/integrate.schema.json");
  const good = readJson("tests/fixtures/engine-contracts/integrate/good.json");
  assert.match(validate(schema, { ...good, cards: [] }).join("\n"), /\$\.cards/u);
  assert.match(validate(schema, { ...good, drafts: [] }).join("\n"), /\$\.drafts is not allowed/u);
  const { gaps, ...withoutGaps } = good;
  assert.match(validate(schema, withoutGaps).join("\n"), /\$\.gaps is required/u);
});

test("craft permits a plain wireframe container", () => {
  const schema = readJson("atelier-engine/contracts/craft.schema.json");
  assert.ok(schema.properties.container.enum.includes("plain"));
});

test("integrate instructions ask for one card, no invented value and an honest number", () => {
  const instructions = readFileSync(path.join(root, "atelier-engine/contracts/integrate.instructions.md"), "utf8");
  for (const rule of [
    "Write one card that serves every place in `needs`.",
    "in the format of `recipes/README.md`",
    // A number is written as the screen has it. Everything else that the catalog does not have is a gap.
    "Never invent a value and never take a near one.",
    "A number that no catalog value says is written exactly as the screen shows it, with its unit",
    "Add no gap for it.",
    "A colour, a font, a shadow or a curve that no catalog value says: do not guess and do not write `undecided`. Leave the line out and add a gap that asks Daniel",
    "`undecided` is for motion only",
    "A formula is never typed",
    "A `NUMBER` line is no mistake",
    "A `BUILD` line that says a number needs Daniel's yes is no mistake either: do not choose another number, and add no gap for it.",
    "Every other `BUILD` line that stays is a gap",
    "Never borrow a word.",
    "`lifecycle` is always `draft`.",
    "`score` is a whole number from 0 to 10",
    "A person reads every card with 6 or lower before it lands",
  ]) assert.ok(instructions.includes(rule), rule);
  // The format takes no typed formula, share or factor, so the instructions do not offer one.
  assert.doesNotMatch(instructions, /Plain layout needs no catalog value|flex factor|`1fr`|calc\(100%/u);
  assert.doesNotMatch(instructions, /template|recipe-requirements|kind-|placeholder/iu);
  // The limit that the instructions name is the limit of the engine.
  const step = readFileSync(path.join(root, "atelier-engine/lib/confirm.mjs"), "utf8");
  assert.match(step, /export const LIMIT = 6;/u);
});

const chainOrders = {
  apply: ["craft", "match", "diagnose", "observe", "classify", "kind-gate", "integrate", "generate", "assemble", "count-handlers", "land", "verify-diff", "faithful-copy", "finish"],
  "apply-try": ["craft", "match", "diagnose", "observe", "classify", "kind-gate", "integrate", "generate", "assemble", "count-handlers", "land", "verify-diff", "faithful-copy"],
  expand: ["craft", "match", "diagnose", "kind-gate", "integrate", "generate", "finish"],
  assemble: ["match", "diagnose", "kind-gate", "integrate", "generate", "copy-contract-kit", "assemble", "count-handlers", "finish"],
  creative: ["craft", "match", "diagnose", "kind-gate", "integrate", "generate", "assemble", "count-handlers", "finish"],
  "creative-try": ["craft", "match", "diagnose", "kind-gate", "integrate", "generate", "assemble", "count-handlers", "land"],
};
// The chains that rebuild a screen that exists: Integrate can read the source of each component there.
const withSourceScreen = ["apply", "apply-try"];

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
        assert.deepEqual(chain.steps.map((step) => step.step), chainOrders[name]);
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
  const modelSteps = new Set(["craft", "match", "integrate", "assemble"]);
  let count = 0;
  for (const name of Object.keys(chainOrders)) {
    const chain = readJson(`atelier-engine/chains/${name}.chain.json`);
    for (const step of chain.steps.filter((row) => modelSteps.has(row.step))) {
      // Without a source screen, Integrate makes no call: each component without a card is a gap.
      if (step.step === "integrate" && !withSourceScreen.includes(name)) {
        assert.equal(step.kind, "script", name);
        continue;
      }
      count += 1;
      assert.deepEqual(
        { kind: step.kind, instructions: step.instructions, schema: step.schema, script: step.script },
        {
          kind: "model",
          instructions: `atelier-engine/contracts/${step.step}.instructions.md`,
          schema: `atelier-engine/contracts/${step.step}.schema.json`,
          // Integrate's script makes one call for each card.
          script: step.step === "integrate" ? "atelier-engine/steps/integrate.mjs" : undefined,
        },
        `${name}:${step.step} is not bound to its contract`,
      );
    }
  }
  assert.equal(count, 18);
});

test("one path makes a component: no chain has an older step, input or generator", () => {
  const gone = /template|openeasel|generator|kind-matches|kind-decisions|recipe-requirements|reference/u;
  for (const name of Object.keys(chainOrders)) {
    assert.doesNotMatch(readFileSync(path.join(root, `atelier-engine/chains/${name}.chain.json`), "utf8"), gone, name);
  }
});

test("the pause for a new component comes before Integrate, and Generate and Finish read what the cards need", () => {
  for (const name of Object.keys(chainOrders)) {
    const { steps } = readJson(`atelier-engine/chains/${name}.chain.json`);
    const at = steps.findIndex((step) => step.step === "kind-gate");
    const [gate, integrate, generate] = steps.slice(at, at + 3);
    assert.deepEqual(gate.inputs, ["job.json", "card-needs.json"], name);
    assert.ok(integrate.inputs.includes("card-decisions.json"), name);
    assert.deepEqual(generate.inputs, ["job.json", "card-decisions.json", "integrate.json"], name);
    const last = steps.at(-1);
    if (last.step === "finish") assert.ok(last.inputs.includes("generated-components.json"), name);
  }
});

test("assemble instructions preserve mapped components and original app-kit markup", () => {
  const instructions = readFileSync(path.join(root, "atelier-engine/contracts/assemble.instructions.md"), "utf8");
  assert.match(instructions, /needComponents/iu);
  assert.match(instructions, /variant and props/iu);
  assert.match(instructions, /slot that takes free content gets the original content/iu);
  assert.ok(instructions.includes("caelos-design-system-catalog/components/<platform>"));
  assert.doesNotMatch(instructions, /template|contentSlot|emptyComponents|`via`/iu);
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
      ["job.json", "wireframe.json", "match.json", "behaviours.json"],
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
