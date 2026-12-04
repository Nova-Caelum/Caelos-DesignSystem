import {
  mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  checkHandlers, formatCoverageRefusal, InputError,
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
  return assemble;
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
  const temporaryFolder = mkdtempSync(path.join(jobFolder, '.count-handlers-'));
  const temporaryScreen = path.join(temporaryFolder, path.basename(assemble.path));

  try {
    writeFileSync(temporaryScreen, assemble.source);
    const result = await checkHandlers({ screen: temporaryScreen, list: behavioursFile });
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
