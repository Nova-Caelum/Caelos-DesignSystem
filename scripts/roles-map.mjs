import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roleCoverage } from '../atelier-engine/lib/kind-vocabulary.mjs';
import { createContext, readCatalog } from './check-recipes.mjs';
import { loadTemplates } from './generate-components.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templates = await loadTemplates(path.join(root, 'templates'));
const catalog = readCatalog(createContext({ candidate: root, gitRoot: root }));
const coverage = roleCoverage({ templates, catalog });
const statuses = ['covered', 'open', 'deferred', 'abstract'];

console.log('role\tstatus\tkinds\ttemplates\tentries');
for (const status of statuses) {
  for (const row of coverage.filter((candidate) => candidate.status === status)) {
    console.log([
      row.role,
      row.status,
      row.kinds.map(({ kind }) => kind).join(','),
      row.kinds.map(({ template }) => template).join(','),
      row.kinds.reduce((total, { entries }) => total + entries.length, 0),
    ].join('\t'));
  }
}

const counts = Object.fromEntries(statuses.map((status) => [
  status,
  coverage.filter((row) => row.status === status).length,
]));
console.log(`counts\t${statuses.map((status) => `${status}=${counts[status]}`).join(' ')} total=${coverage.length}`);
