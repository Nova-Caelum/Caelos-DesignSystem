import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { outsideVault } from '../../atelier-engine/lib/openeasel-package.mjs';

export function isolatedCommands(run) {
  const home = join(outsideVault(run), 'sandbox');
  mkdirSync(home);
  const env = {
    PATH: process.env.PATH, HOME: home, TMPDIR: home, LC_ALL:'C',
    GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_TERMINAL_PROMPT:'0', GIT_ALLOW_PROTOCOL:'file',
    GIT_AUTHOR_NAME:'Package proof', GIT_AUTHOR_EMAIL:'proof@example.invalid',
    GIT_COMMITTER_NAME:'Package proof', GIT_COMMITTER_EMAIL:'proof@example.invalid',
    GIT_AUTHOR_DATE:'2000-01-01T00:00:00Z', GIT_COMMITTER_DATE:'2000-01-01T00:00:00Z',
    npm_config_userconfig:join(home,'empty-user-config'), npm_config_globalconfig:join(home,'empty-global-config'),
    npm_config_cache:join(home,'cache'), npm_config_offline:'true', npm_config_update_notifier:'false',
    npm_config_ignore_scripts:'true', npm_config_fund:'false', npm_config_audit:'false',
    npm_config_registry:'http://invalid.invalid/', npm_config_logs_max:'0',
  };
  return (cwd, program, ...args) => execFileSync(program, args, {
    cwd:outsideVault(cwd), env, encoding:'utf8', timeout:60000, stdio:['ignore','pipe','inherit']
  }).trim();
}

export function pack(cmd, source, run, tag) {
  const dir = join(run, tag);
  mkdirSync(dir);
  const raw = cmd(source, 'npm', 'pack', '--json', '--pack-destination', outsideVault(dir));
  writeFileSync(join(dir,'pack.json'), raw + '\n');
  const [info] = JSON.parse(raw);
  return {archive:outsideVault(join(dir,info.filename)), info};
}

export function localPin(cmd, source) {
  const git = (...args) => cmd(source, 'git', ...args);
  git('init', '--quiet', '-b', 'package-test');
  git('add', '--', 'generated', 'assets', 'src', 'package.json');
  git('commit', '-qm', 'Local package fixture');
  const revision = git('rev-parse', 'HEAD');
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.equal(git('status', '--porcelain'), '');
  return 'git+' + pathToFileURL(source).href + '#' + revision;
}

export function install({cmd, consumer, checkout, typesRoot, name, spec}) {
  mkdirSync(consumer);
  assert.equal(outsideVault(consumer), consumer);
  assert(!existsSync(join(consumer, 'node_modules')));
  const dependencies = {[name]: spec};
  for (const dependency of ['react', 'react-dom', 'scheduler', '@types/react', 'csstype']) {
    const root = ['@types/react', 'csstype'].includes(dependency) ? typesRoot : join(checkout, 'node_modules');
    dependencies[dependency] = 'file:' + outsideVault(join(root, dependency));
  }
  writeFileSync(join(consumer,'package.json'), JSON.stringify({
    name:'isolated-consumer', version:'0.0.1', private:true, type:'module', dependencies,
  }, null, 2));
  assert.equal(cmd(consumer, 'npm', 'prefix'), consumer);
  cmd(consumer, 'npm', 'install', '--offline', '--ignore-scripts', '--install-links', '--no-workspaces');
  const lock = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8'));
  for (const dependency of Object.keys(dependencies)) {
    const path = join(consumer, 'node_modules', dependency);
    assert.equal(outsideVault(path), path, 'unexpected link ' + dependency);
  }
  const record = lock.packages['node_modules/' + name];
  if (spec.startsWith('git+')) assert.equal(record.resolved.split('#')[1], spec.split('#')[1]);
  return record;
}
