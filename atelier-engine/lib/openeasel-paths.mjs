import { createRequire } from 'node:module';

const ts = createRequire(import.meta.url)('typescript');
export const configFile = 'tsconfig.json';

// Only local, single-target wildcard mappings are supported. Never invoke a
// config loader, plugin, package reader or the machine's module search path.
export function localPaths(files) {
  if (!Object.hasOwn(files, configFile)) return () => undefined;
  const raw = files[configFile];
  const config = typeof raw === 'string' && JSON.parse(raw);
  const options = config?.compilerOptions;
  const paths = options?.paths;
  const segment = /^(?!\.{1,2}$|node_modules$)[\w@.-]+$/;
  const safe = path => path.split('/').every(part => segment.test(part));
  if (!options || config.extends !== undefined || ![undefined, '.', './'].includes(options.baseUrl) ||
      !paths || typeof paths !== 'object' || Array.isArray(paths) ||
      options.moduleSuffixes !== undefined || options.rootDirs !== undefined ||
      ![undefined, 'bundler'].includes(options.moduleResolution?.toLowerCase())) {
    throw Error('Unsupported project paths');
  }
  const prefixes = Object.keys(paths).map(pattern => {
    const targets = paths[pattern];
    if (!pattern.endsWith('/*') || !safe(pattern.slice(0, -2)) ||
        !Array.isArray(targets) || targets.length !== 1 || typeof targets[0] !== 'string' ||
        !targets[0].startsWith('./') || !targets[0].endsWith('/*') ||
        (targets[0] !== './*' && !safe(targets[0].slice(2, -2)))) {
      throw Error('Unsupported project paths');
    }
    return pattern.slice(0, -1);
  }).sort((a, b) => b.length - a.length);
  const root = '/repo/';
  const host = {
    fileExists: file => file.startsWith(root) && !file.includes('/node_modules/') &&
      Object.hasOwn(files, file.slice(root.length)),
    readFile: () => undefined,
  };
  const compiler = { moduleResolution: ts.ModuleResolutionKind.Bundler, pathsBasePath: root, paths };
  // undefined means unmapped. null reserves a missing/unsafe local import
  // so an external allowlist cannot silently excuse it.
  return (file, name) => {
    const prefix = prefixes.find(key => name?.startsWith(key));
    if (!prefix) return undefined;
    const tail = name.slice(prefix.length);
    if (!safe(tail)) return null;
    if (name.endsWith('.css')) {
      const css = paths[prefix + '*'][0].slice(2, -1) + tail;
      return host.fileExists(root + css) ? css : null;
    }
    const found = ts.resolveModuleName(name, root + file, compiler, host).resolvedModule;
    if (!found || found.isExternalLibraryImport || !host.fileExists(found.resolvedFileName)) return null;
    return found.resolvedFileName.slice(root.length);
  };
}
