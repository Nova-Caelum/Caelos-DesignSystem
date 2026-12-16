// Template-land step with the switch on: land each OpenEasel component the
// template step generated. Every file must still hash to its manifest entry; the
// files go to openeasel/<Name>/ in the job folder with the manifest beside them.
// No template kind is landed, so Integrate assigns kinds exactly as with the
// template path when nothing lands.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const files = ['components.js', 'components.d.ts', 'components.css'];

export function openeaselLand({ jobFolder }) {
  const drafts = JSON.parse(readFileSync(path.join(jobFolder, 'template-drafts.json'), 'utf8'));
  if (drafts?.generator !== 'openeasel' || !Array.isArray(drafts.components)) {
    throw new Error('template-drafts.json was not written by OpenEasel generation; rerun the template step with the switch on');
  }
  const components = drafts.components.map(({ name, status, files: generated, manifest }) => {
    if (typeof name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(name)) {
      throw new Error(`component name ${JSON.stringify(name)} is not PascalCase; rerun the template step`);
    }
    if (status !== 'clean') throw new Error(`${name} was refused at generation; there is nothing to land`);
    const folder = path.join('openeasel', name);
    const written = {};
    for (const file of files) {
      const text = generated?.[file];
      if (typeof text !== 'string' || sha256(text) !== manifest?.files?.[file]) {
        throw new Error(`${name} ${file} does not match its manifest; regenerate it`);
      }
      written[file] = sha256(text);
    }
    mkdirSync(path.join(jobFolder, folder), { recursive: true });
    for (const file of files) writeFileSync(path.join(jobFolder, folder, file), generated[file]);
    writeFileSync(path.join(jobFolder, folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return { name, folder, files: written };
  });
  const result = { generator: 'openeasel', platform: drafts.platform, landed: [], components };
  writeFileSync(path.join(jobFolder, 'template-land.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--job');
  try {
    if (at < 0 || !args[at + 1]) throw new Error('arguments are invalid; use openeasel-land --job <folder>');
    openeaselLand({ jobFolder: path.resolve(args[at + 1]) });
  } catch (error) {
    console.error(`openeasel-land: ${error.message}`);
    process.exitCode = 2;
  }
}
