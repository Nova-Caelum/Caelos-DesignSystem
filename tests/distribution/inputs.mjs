import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cpSync, mkdirSync } from 'node:fs';
import { outsideVault } from '../../atelier-engine/lib/openeasel-package.mjs';
import assert from 'node:assert/strict';

export async function example(checkout) {
  const load = path => import(pathToFileURL(join(checkout, path)));
  const [{scoped}, {convert}, {generate}] = await Promise.all([
    load('tests/fixtures/openeasel-scoped.mjs'), load('atelier-engine/lib/openeasel-convert.mjs'),
    load('atelier-engine/lib/openeasel-generate.mjs'),
  ]);
  const input = scoped();
  const conversion = convert(input);
  assert.equal(conversion.status, 'clean');
  const request = {catalog:input.catalog,bindings:input.bindings,ir:conversion.ir};
  const output = generate(request);
  assert.equal(output.status, 'clean');
  return {input,request,output,platform:conversion.ir.recipe.platform};
}

export function prepareTypes(build, typesRoot) {
  outsideVault(build);
  for (const dep of ['@types/react', 'csstype']) {
    const path = outsideVault(join(typesRoot, dep));
    const dest = join(build, 'node_modules', dep);
    mkdirSync(dirname(dest), {recursive:true});
    cpSync(path, dest, {recursive:true});
  }
}
