// The files of this repo that the component builder runs: what scripts/generate-components.mjs imports, read from
// its import lines each time, and templates/, which it loads by folder.
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

function filesBelow(root, folder) {
  try {
    return readdirSync(path.join(root, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export function builderFiles(root) {
  const { metafile } = require('esbuild').buildSync({
    absWorkingDir: root, entryPoints: ['scripts/generate-components.mjs'], bundle: true, write: false, metafile: true,
    platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
  });
  return [...Object.keys(metafile.inputs), ...filesBelow(root, 'templates')].sort();
}

// The bytes of a regular file. A link or a missing file has none.
function bytes(file) {
  try {
    return lstatSync(file).isFile() ? readFileSync(file) : undefined;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}

// The builder files that are not byte for byte the same in the candidate. The candidate is only read.
export function differingBuilderFiles(trusted, candidate) {
  const files = new Set([...builderFiles(trusted), ...filesBelow(candidate, 'templates')]);
  return [...files].sort().filter((file) => {
    const theirs = bytes(path.join(candidate, file));
    return !theirs || !bytes(path.join(trusted, file))?.equals(theirs);
  });
}
