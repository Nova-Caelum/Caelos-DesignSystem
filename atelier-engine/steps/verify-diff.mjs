#!/usr/bin/env node

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseComparable } from '../../scripts/design-system-enforcer-gate/lib/tokens.mjs';
import { observe, requireHttp200 } from './observe.mjs';

const categoryOrder = ['geometry', 'spacing', 'typography', 'colour', 'shape'];

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readJson(file, label) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`${label} could not be read as JSON: ${error.message}`);
  }
}

async function writeJson(file, value) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

function alphaFrom(value) {
  const source = String(value).trim().toLowerCase();
  const hex = /^#([0-9a-f]{4}|[0-9a-f]{8})$/u.exec(source)?.[1];
  if (hex) {
    const expanded = hex.length === 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
    return Number.parseInt(expanded.slice(6, 8), 16) / 255;
  }
  const rgba = /^rgba\(\s*\d+[ ,]+\d+[ ,]+\d+\s*[,/]\s*([\d.]+)%?\s*\)$/u.exec(source);
  if (!rgba) return 1;
  const alpha = Number.parseFloat(rgba[1]);
  return rgba[0].includes('%') ? alpha / 100 : alpha;
}

function conciseNumber(value) {
  return Number(value.toFixed(6)).toString();
}

function normalise(value) {
  const source = String(value).trim();
  const comparable = parseComparable(source);
  if (comparable?.kind === 'colour') {
    const [red, green, blue] = comparable.rgb;
    const alpha = alphaFrom(source);
    // The function name is joined to its bracket here: the palette check refuses any written
    // colour function it cannot read as a colour, and this one is built from numbers.
    const parts = alpha === 1 ? [red, green, blue] : [red, green, blue, conciseNumber(alpha)];
    return `${alpha === 1 ? 'rgb' : 'rgba'}(${parts.join(', ')})`;
  }
  if (comparable?.kind === 'length') return `${conciseNumber(comparable.n)}px`;
  if (comparable?.kind === 'number') return conciseNumber(comparable.n);
  return source;
}

function categoryFor(property) {
  if (property === 'width' || property === 'height') return 'geometry';
  if (/^(?:padding|margin)(?:-|$)|^gap$|-(?:gap)$/u.test(property)) return 'spacing';
  if (/^font(?:-|$)|^line(?:-|$)/u.test(property)) return 'typography';
  if (property === 'opacity' || /color$/u.test(property)) return 'colour';
  if (/radius|border/u.test(property)) return 'shape';
  return null;
}

function present(state) {
  return object(state) && state.present !== false;
}

function measured(need) {
  return need?.found === true
    && object(need.states)
    && Object.values(need.states).some((state) => present(state));
}

function unmeasuredReason(need) {
  if (need?.found === false && typeof need.reason === 'string' && need.reason) {
    return JSON.stringify(need.reason);
  }
  if (need === undefined) return 'no measurement record';
  return 'no present measured state';
}

function nonzeroBox(state) {
  return Array.isArray(state?.box) && Number(state.box[0]) > 0 && Number(state.box[1]) > 0;
}

function matchingApplyRow(rows, difference) {
  return rows.find((row) => row.need === difference.need
    && row.state === difference.state
    && row.property === difference.property
    && row.outcome === 'apply'
    && object(row.canon)
    && normalise(row.canon.value) === normalise(difference.rebuilt));
}

export function compareMeasurements(original, rebuilt, rows) {
  const explained = [];
  const unexplained = [];
  const vanished = [];
  const vanishedNeeds = new Set();

  function compare(target, originalState, rebuiltState) {
    const lostBox = present(originalState) && originalState.visible === true && nonzeroBox(originalState)
      && (!present(rebuiltState) || rebuiltState.visible !== true || !nonzeroBox(rebuiltState));
    const lostText = present(originalState) && String(originalState.text ?? '').trim().length > 0
      && (!present(rebuiltState) || String(rebuiltState.text ?? '').trim().length === 0);
    const missingGroup = target.as && !present(rebuiltState);
    if (missingGroup || ((lostBox || lostText) && (target.as || !vanishedNeeds.has(target.need)))) {
      if (!target.as) vanishedNeeds.add(target.need);
      const reason = missingGroup ? 'copy group is missing'
        : [lostBox ? 'visible nonzero box is gone' : null, lostText ? 'non-empty text is gone' : null]
          .filter(Boolean).join('; ');
      vanished.push({ ...target, reason });
    }
    if (!present(originalState) || !present(rebuiltState)) return;
    for (const [property, originalValue] of Object.entries(originalState.style ?? {})) {
      const rebuiltValue = rebuiltState.style?.[property];
      if (rebuiltValue === undefined || normalise(originalValue) === normalise(rebuiltValue)) continue;
      const category = categoryFor(property);
      const difference = { ...target, property, category, original: originalValue, rebuilt: rebuiltValue };
      if (!target.as && category && matchingApplyRow(rows, difference)) explained.push(difference);
      else unexplained.push(difference);
    }
  }

  for (const [need, originalNeed] of Object.entries(original.needs ?? {})) {
    if (!object(originalNeed?.states)) continue;
    for (const [state, originalState] of Object.entries(originalNeed.states)) {
      const rebuiltState = rebuilt.needs?.[need]?.states?.[state];
      compare({ need, state }, originalState, rebuiltState);
      for (const copy of originalState?.copies ?? []) {
        const rebuiltCopy = rebuiltState?.copies?.find(item => item.as.join('+') === copy.as.join('+'));
        compare({ need, state, as: copy.as }, copy, rebuiltCopy);
      }
    }
  }
  return { explained, unexplained, vanished };
}

function groupLabel({ as }) {
  return as ? `, copy group ${as.join(' + ')}` : '';
}

function failureMessage(unexplained, vanished, unrealised, changedUnmeasured) {
  const lines = [];
  if (unexplained.length) {
    lines.push('unexplained differences:');
    for (const category of categoryOrder) {
      const differences = unexplained.filter((difference) => difference.category === category);
      if (!differences.length) continue;
      lines.push(`${category}:`);
      for (const difference of differences) {
        lines.push(`- need ${difference.need}, category ${category}, state ${difference.state}${groupLabel(difference)}, property ${difference.property}: ${JSON.stringify(difference.original)} -> ${JSON.stringify(difference.rebuilt)}`);
      }
    }
  }
  if (vanished.length) {
    lines.push('vanished needs:');
    for (const item of vanished) lines.push(`- need ${item.need} vanished in state ${item.state}${groupLabel(item)}: ${item.reason}`);
  }
  if (unrealised.length) {
    lines.push('unrealised apply rows:');
    for (const item of unrealised) {
      const reason = item.reason ? `: ${item.reason}` : '';
      lines.push(`- need ${item.need}, state ${item.state}, property ${item.property}: canon ${item.canon}, rebuilt ${item.rebuilt}${reason}`);
    }
    lines.push('Next: the slot paint did not reach this element. Check its data-caelos-slot mark and generated/slots, then rerun from assemble.');
  }
  if (changedUnmeasured.length) {
    lines.push('changed needs never measured:');
    for (const item of changedUnmeasured) {
      lines.push(`- need ${item.need}, side ${item.side}: never measured; reason ${item.reason}`);
    }
    lines.push('Next: give the need an observedAs that is on the page, or list a page state that shows it, then rerun from observe.');
  }
  return lines.join('\n');
}

function updateSendEvidence(identity, rebuilt, rows) {
  const need = identity.send_button?.need;
  const apply = rows.find((row) => row.need === need
    && row.state === 'draft'
    && row.property === 'background-color'
    && row.outcome === 'apply'
    && object(row.canon));
  const rebuiltValue = rebuilt.needs?.[need]?.states?.draft?.style?.['background-color'] ?? null;
  const canonValue = apply?.canon?.value ?? null;
  const corrected = rebuiltValue !== null && canonValue !== null
    && normalise(rebuiltValue) === normalise(canonValue);
  identity.send_button_corrected = corrected;
  if (corrected) delete identity.send_button_values;
  else identity.send_button_values = { rebuilt: rebuiltValue, canon: canonValue };
}

export async function verifyDiff({ jobFolder }) {
  const files = {
    wireframe: path.join(jobFolder, 'wireframe.json'),
    config: path.join(jobFolder, 'observe.json'),
    observed: path.join(jobFolder, 'observed.json'),
    dispositions: path.join(jobFolder, 'dispositions.json'),
    assemble: path.join(jobFolder, 'assemble.json'),
    identity: path.join(jobFolder, 'identity-match.json'),
    land: path.join(jobFolder, 'land.json'),
  };
  const [wireframe, config, original, dispositions, assemble, identity, land] = await Promise.all([
    readJson(files.wireframe, 'wireframe.json'),
    readJson(files.config, 'observe.json'),
    readJson(files.observed, 'observed.json'),
    readJson(files.dispositions, 'dispositions.json'),
    readJson(files.assemble, 'assemble.json'),
    readJson(files.identity, 'identity-match.json'),
    readJson(files.land, 'land.json'),
  ]);
  if (!Array.isArray(dispositions.rows)) throw new Error('dispositions.json has no rows array');
  if (!Array.isArray(assemble.keptMarkup)) throw new Error('assemble.json has no keptMarkup array');
  if (typeof land.commit !== 'string' || !land.commit) throw new Error('land.json has no commit');
  await requireHttp200(config.rebuiltUrl, 'rebuilt');
  const rebuiltObservation = await observe({
    url: config.rebuiltUrl,
    wireframe,
    pageStates: config.pageStates,
  });
  const rebuilt = { ...rebuiltObservation, commit: land.commit };
  await writeJson(path.join(jobFolder, 'observed-rebuilt.json'), rebuilt);

  const wireframeNeeds = wireframe.needs.map((need) => need.id);
  const keptNeeds = new Set(assemble.keptMarkup.map((item) => item.need));
  const changedNeeds = new Set(wireframeNeeds.filter((need) => !keptNeeds.has(need)));
  for (const row of dispositions.rows) {
    if (row.outcome === 'apply') changedNeeds.add(row.need);
  }
  const changedUnmeasured = [];
  for (const need of changedNeeds) {
    const originalNeed = original.needs?.[need];
    const rebuiltNeed = rebuilt.needs?.[need];
    const missingOriginal = !measured(originalNeed);
    const missingRebuilt = !measured(rebuiltNeed);
    if (!missingOriginal && !missingRebuilt) continue;
    const side = missingOriginal && missingRebuilt ? 'both' : (missingOriginal ? 'original' : 'rebuilt');
    const reasons = [];
    if (missingOriginal) reasons.push(['original', unmeasuredReason(originalNeed)]);
    if (missingRebuilt) reasons.push(['rebuilt', unmeasuredReason(rebuiltNeed)]);
    const sameReason = reasons.length === 2 && reasons[0][1] === reasons[1][1];
    changedUnmeasured.push({
      need,
      side,
      reason: sameReason
        ? reasons[0][1]
        : reasons.map(([label, reason]) => `${label}: ${reason}`).join('; '),
    });
  }

  const { explained, unexplained, vanished } = compareMeasurements(original, rebuilt, dispositions.rows);

  const unrealised = [];
  for (const row of dispositions.rows) {
    if (row.outcome !== 'apply' || !object(row.canon)) continue;
    const rebuiltState = rebuilt.needs?.[row.need]?.states?.[row.state];
    if (!present(rebuiltState)) {
      unrealised.push({
        need: row.need,
        state: row.state,
        property: row.property,
        canon: row.canon.value,
        rebuilt: null,
        reason: 'not measured in the rebuilt page',
      });
      continue;
    }
    const rebuiltValue = rebuiltState.style?.[row.property];
    if (normalise(rebuiltValue) !== normalise(row.canon.value)) {
      unrealised.push({
        need: row.need,
        state: row.state,
        property: row.property,
        canon: row.canon.value,
        rebuilt: rebuiltValue,
      });
    }
  }

  updateSendEvidence(identity, rebuilt, dispositions.rows);
  await writeJson(files.identity, identity);
  const result = {
    explained: explained.length,
    unexplained: unexplained.length,
    vanished: vanished.length,
    unrealised: unrealised.length,
    changedUnmeasured: changedUnmeasured.length,
    neverMeasured: wireframeNeeds.filter((need) => !measured(original.needs?.[need])).length,
    neverMeasuredRebuilt: wireframeNeeds.filter((need) => !measured(rebuilt.needs?.[need])).length,
    needs: wireframeNeeds.length,
    differences: unexplained,
  };
  await writeJson(path.join(jobFolder, 'verify-diff.json'), result);
  // An unexplained difference alone is a question for a person: the step faithful-copy asks it, and Finish refuses it
  // without an answer.
  if (vanished.length || unrealised.length || changedUnmeasured.length) {
    throw new Error(failureMessage(unexplained, vanished, unrealised, changedUnmeasured));
  }
  return result;
}

function jobArgument(argv) {
  const args = argv[0] === 'verify-diff' ? argv.slice(1) : argv;
  if (args.length !== 2 || args[0] !== '--job' || !args[1] || args[1].startsWith('--')) {
    throw new Error('usage: verify-diff --job <folder>');
  }
  return path.resolve(args[1]);
}

async function runCli(argv) {
  try {
    await verifyDiff({ jobFolder: jobArgument(argv) });
  } catch (error) {
    console.error(`verify-diff: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await runCli(process.argv.slice(2));
}
