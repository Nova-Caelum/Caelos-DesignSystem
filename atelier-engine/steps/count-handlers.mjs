import {
  existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  checkHandlers, componentUses, formatCoverageRefusal, InputError,
} from '../../scripts/behaviour-check/count-handlers.mjs';

class StepInputError extends Error {
  constructor(reason, next) {
    super(reason);
    this.next = next;
  }
}

class HandlerRefusal extends Error {}

function readAssemble(file) {
  let assemble;
  try {
    assemble = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new StepInputError(`assemble.json is not valid JSON: ${error.message}`, 'fix assemble.json and run count-handlers again');
  }
  if (!assemble || typeof assemble !== 'object' || Array.isArray(assemble)) {
    throw new StepInputError('assemble.json is not an object', 'fix assemble.json against assemble.schema.json and run count-handlers again');
  }
  if (typeof assemble.source !== 'string' || !assemble.source.trim()) {
    throw new StepInputError('assemble.json has no source', 'add Assemble\'s non-empty source to assemble.json and run count-handlers again');
  }
  if (typeof assemble.path !== 'string' || !assemble.path.trim()) {
    throw new StepInputError('assemble.json has no path', 'add Assemble\'s .tsx path to assemble.json and run count-handlers again');
  }
  if (!['.jsx', '.tsx'].includes(path.extname(assemble.path).toLowerCase())) {
    throw new StepInputError(`assemble.json path '${assemble.path}' is not JSX or TSX`, 'fix path to name the assembled .jsx or .tsx screen and run count-handlers again');
  }
  if (Array.isArray(assemble.slotStylesheets) && assemble.slotStylesheets.length === 0
    && assemble.source.includes('data-caelos-slot')) {
    throw new StepInputError(
      'count-handlers step: assemble.json source item "data-caelos-slot" requires slotStylesheets, but that field is empty. Next: re-run Assemble.',
      're-run Assemble',
    );
  }
  return assemble;
}

function validateHandlerManifest(assemble, behavioursFile) {
  if (!Array.isArray(assemble.handlers) || assemble.handlers.length !== 0) return;
  let behaviours;
  try {
    behaviours = JSON.parse(readFileSync(behavioursFile, 'utf8'));
  } catch {
    return;
  }
  const item = Array.isArray(behaviours?.lines)
    ? behaviours.lines.find(({ handler }) => typeof handler === 'string' && handler)
    : undefined;
  if (item) {
    throw new StepInputError(
      `count-handlers step: assemble.json field "handlers" has no declared handlers for behaviours.json item ${JSON.stringify(item.id)} handler ${JSON.stringify(item.handler)}. Next: re-run Assemble.`,
      're-run Assemble',
    );
  }
}

// What Generate says of the components: `pick('role')` is the role of each one that has it, by its name on the page.
function designSystemComponents(jobFolder) {
  const file = path.join(jobFolder, 'generated-components.json');
  const { components, needComponents = [] } = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { components: [] };
  const pick = (field) => Object.fromEntries(components.filter((row) => row[field]).map((row) => [row.component, row[field]]));
  return { pick, needComponents };
}

// The app gives a component its behavior. A page that leaves that out has a component that does nothing, or none at all.
// The page does not say which place an element is, so one use counts for every place of that component.
function behaviorProblems({ source, path: page, keptMarkup = [] }, { pick, needComponents }) {
  const files = pick('behavior');
  const uses = componentUses(source, page, new Set(Object.keys(files)), 'behavior');
  const unsaid = needComponents.filter(({ need, component }) => Object.hasOwn(files, component ?? '')
    && !uses.some(({ tag }) => tag === component) && !keptMarkup.some((row) => row.need === need));
  return [
    ...uses.filter(({ given }) => !given).map(({ tag, at }) => `${tag} at ${at} has no behavior: give it the prop behavior (BehaviorProps in ${files[tag]}), or keep the element of the source screen and say in keptMarkup what the app has to give first`),
    ...unsaid.map(({ need, component }) => `${need} has ${component}, and the page neither uses it nor says in keptMarkup why`),
  ];
}

function writeResult(jobFolder, result, passed) {
  writeFileSync(
    path.join(jobFolder, 'handler-count.json'),
    `${JSON.stringify({ passed, ...result }, null, 2)}\n`,
  );
}

export async function countHandlers({ jobFolder }) {
  const assembleFile = path.join(jobFolder, 'assemble.json');
  const behavioursFile = path.join(jobFolder, 'behaviours.json');
  const assemble = readAssemble(assembleFile);
  validateHandlerManifest(assemble, behavioursFile);
  const temporaryFolder = mkdtempSync(path.join(jobFolder, '.count-handlers-'));
  const temporaryScreen = path.join(temporaryFolder, path.basename(assemble.path));

  try {
    writeFileSync(temporaryScreen, assemble.source);
    const design = designSystemComponents(jobFolder);
    const checked = await checkHandlers({
      screen: temporaryScreen, list: behavioursFile, components: { roles: design.pick('role'), names: design.pick('nameFrom') },
    });
    const result = { ...checked, problems: [...checked.problems, ...behaviorProblems(assemble, design)] };
    const passed = result.missing.length === 0 && result.problems.length === 0;
    writeResult(jobFolder, result, passed);
    if (!passed) {
      throw new HandlerRefusal(
        `Handler check refused: ${formatCoverageRefusal(result)} Next: address every missing occurrence and problem, then rerun count-handlers.`,
      );
    }
    return result;
  } finally {
    rmSync(temporaryFolder, { recursive: true, force: true });
  }
}

async function runAsStep(args) {
  const flag = args.indexOf('--job');
  const jobFolder = flag < 0 ? null : args[flag + 1];
  if (args[0] !== 'count-handlers' || !jobFolder) {
    throw new StepInputError(
      'arguments are invalid',
      'use count-handlers --job <folder>',
    );
  }
  await countHandlers({ jobFolder: path.resolve(jobFolder) });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    await runAsStep(process.argv.slice(2));
  } catch (error) {
    if (error instanceof HandlerRefusal) {
      console.error(`count-handlers: ${error.message}`);
      process.exitCode = 1;
    } else if (error instanceof StepInputError || error instanceof InputError) {
      console.error(`count-handlers: Handler check could not run: ${error.message}. Next: ${error.next}.`);
      process.exitCode = 2;
    } else {
      console.error(`count-handlers: Handler check could not run: ${error instanceof Error ? error.message : String(error)}. Next: fix the named error and rerun count-handlers.`);
      process.exitCode = 2;
    }
  }
}
