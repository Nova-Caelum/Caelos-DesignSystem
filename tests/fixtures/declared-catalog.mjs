// For tests of engine wiring, not of the platform rule (CLS-177): declare shared on
// every top-level group of a throwaway catalog copy, so no alias link is refused as
// unknown. A declaration on a value or nearer entry still wins.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function declareShared(catalogDirectory) {
  for (const name of readdirSync(catalogDirectory).filter((file) => /^0\d-.*\.tokens\.json$/u.test(file))) {
    const file = path.join(catalogDirectory, name);
    const tree = JSON.parse(readFileSync(file, 'utf8'));
    for (const group of Object.values(tree)) group.$extensions = { ...group.$extensions, 'app.caelos': { ...group.$extensions?.['app.caelos'], platform: 'shared' } };
    writeFileSync(file, `${JSON.stringify(tree, null, 2)}\n`);
  }
  return catalogDirectory;
}
