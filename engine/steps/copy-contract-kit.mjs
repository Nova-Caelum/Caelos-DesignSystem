import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const kitFolder = fileURLToPath(new URL('../contract-kit/', import.meta.url));
const kitFiles = ['recorded.ts', 'index.ts'];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Copies the kit into a contract folder, byte-equal. A folder holding a different copy of either
// file is refused before anything is written; an identical copy is fine.
export function copyContractKit({ contractFolder }) {
  if (typeof contractFolder !== 'string' || !contractFolder.trim()) {
    throw new Error('copy-contract-kit requires the contract folder; pass contractFolder');
  }
  const kit = kitFiles.map((name) => ({ name, bytes: readFileSync(path.join(kitFolder, name)) }));
  for (const { name, bytes } of kit) {
    const target = path.join(contractFolder, name);
    if (existsSync(target) && !readFileSync(target).equals(bytes)) {
      throw new Error(`${target} already holds a different ${name} than the contract kit; restore it from the kit or remove it, then run again`);
    }
  }
  mkdirSync(contractFolder, { recursive: true });
  for (const { name, bytes } of kit) writeFileSync(path.join(contractFolder, name), bytes);
  return { contractFolder, files: kit.map(({ name, bytes }) => ({ name, sha256: sha256(bytes) })) };
}

// Chain step: node copy-contract-kit.mjs <step> --job <folder>. The job's backend-contract is the
// contract folder; the result is written to the job's contract-kit.json.
function runAsStep(args) {
  const flag = args.indexOf('--job');
  const job = flag < 0 ? null : args[flag + 1];
  if (!job) throw new Error('usage: copy-contract-kit.mjs <step> --job <folder>');
  const result = copyContractKit({ contractFolder: path.join(job, 'backend-contract') });
  writeFileSync(path.join(job, 'contract-kit.json'), `${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    runAsStep(process.argv.slice(2));
  } catch (error) {
    console.error(`copy-contract-kit: ${error.message}`);
    process.exitCode = 1;
  }
}
