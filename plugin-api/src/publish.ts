// Builds @newses/plugin-api to JavaScript in plugin-api/dist, as npm publishes it, versioned from
// PLUGIN_API_VERSION, and shows what would be published; --publish publishes it. --version names a
// prerelease of PLUGIN_API_VERSION (0.1.5-rc.1), published to the `next` dist-tag; --check fails
// when the declarations differ from those of the PLUGIN_API_VERSION npm has.
//
//   node plugin-api/src/publish.ts [--check] [--publish] [--version VERSION] [--otp CODE]
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PLUGIN_API_VERSION } from './index.ts';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(PACKAGE, 'dist');

/** The workspace's package.json, as far as publishing reads it. */
export interface SourceManifest {
  name: string;
  description?: string;
  license?: string;
  repository?: unknown;
  exports: Record<string, string>;
  peerDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * The published package.json: the workspace's, versioned, public, without its scripts and
 * development dependencies, its exports pointing at the built JavaScript and declarations.
 */
export function publishManifest(source: SourceManifest, version: string) {
  const built = (path: string) => path.replace(/^\.\/src\//, './').replace(/\.ts$/, '');
  return {
    name: source.name,
    version,
    description: source.description,
    license: source.license,
    repository: source.repository,
    homepage: 'https://newses.app/guide/plugin-authors',
    type: 'module',
    sideEffects: false,
    engines: { node: '>=24' },
    exports: Object.fromEntries(
      Object.entries(source.exports).map(([entry, path]) => [
        entry,
        { types: `${built(path)}.d.ts`, default: `${built(path)}.js` },
      ]),
    ),
    peerDependencies: source.peerDependencies,
  };
}

/** Declarations import each other by `.js`, as the JavaScript does. */
export const declarationImports = (text: string) =>
  text.replace(/(from\s+['"]\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1.js$2');

/**
 * The package version to publish: `apiVersion` itself, or a release candidate of it
 * (`0.1.5-rc.1`), which a `plugin-api-v…` tag names. Throws on any other version, so a tag and the
 * code can't disagree.
 */
export function packageVersion(requested: string | undefined, apiVersion: string): string {
  if (requested === undefined || requested === apiVersion) return apiVersion;
  const candidate = /^(.+)-rc\.([1-9]\d*)$/.exec(requested);
  if (candidate?.[1] === apiVersion) return requested;
  throw new Error(
    `${requested} is not PLUGIN_API_VERSION ${apiVersion} or a release candidate of it (${apiVersion}-rc.1)`,
  );
}

/** The dist-tag a version goes to: prereleases to `next`, so installs get them only by asking. */
export const distTag = (version: string) => (version.includes('-') ? 'next' : 'latest');

/** The declaration files whose text differs between two builds, or that only one of them has. */
export function changedDeclarations(
  built: Record<string, string>,
  published: Record<string, string>,
): string[] {
  const names = new Set([...Object.keys(built), ...Object.keys(published)]);
  return [...names].filter((name) => built[name] !== published[name]).sort();
}

/** The `.d.ts` files in `dir`, by name. */
const declarationsIn = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir)
      .filter((name) => name.endsWith('.d.ts'))
      .map((name) => [name, readFileSync(join(dir, name), 'utf8')]),
  );

const run = (
  command: string,
  args: string[],
  cwd = PACKAGE,
  stderr: 'inherit' | 'pipe' = 'inherit',
) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', stderr] });

/** Whether npm has this version of the package. */
function published(name: string, version: string): boolean {
  try {
    return (
      run('npm', ['view', `${name}@${version}`, 'version'], PACKAGE, 'pipe').trim() === version
    );
  } catch {
    // npm view fails for a package it has never seen.
    return false;
  }
}

/** The declarations of `name@version` as npm has them. */
function publishedDeclarations(name: string, version: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-api-'));
  try {
    const [packed] = JSON.parse(
      run('npm', ['pack', `${name}@${version}`, '--pack-destination', dir, '--json'], dir, 'pipe'),
    ) as { filename: string }[];
    if (!packed) throw new Error(`npm pack ${name}@${version} returned nothing`);
    run('tar', ['-xzf', packed.filename], dir);
    const unpacked = join(dir, 'package');
    if (!existsSync(unpacked)) throw new Error(`${packed.filename} has no package folder`);
    return declarationsIn(unpacked);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean', default: false },
      publish: { type: 'boolean', default: false },
      version: { type: 'string' },
      otp: { type: 'string' },
    },
  });
  const source = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')) as SourceManifest;
  let version: string;
  try {
    version = packageVersion(values.version, PLUGIN_API_VERSION);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  const manifest = publishManifest(source, version);

  rmSync(DIST, { recursive: true, force: true });
  run(join(PACKAGE, '..', 'node_modules', '.bin', 'tsc'), ['-p', 'tsconfig.build.json']);
  for (const file of readdirSync(DIST).filter((name) => name.endsWith('.d.ts'))) {
    const path = join(DIST, file);
    writeFileSync(path, declarationImports(readFileSync(path, 'utf8')));
  }
  writeFileSync(join(DIST, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  copyFileSync(join(PACKAGE, 'README.md'), join(DIST, 'README.md'));
  copyFileSync(join(PACKAGE, '..', 'LICENSE'), join(DIST, 'LICENSE'));

  const id = `${manifest.name}@${manifest.version}`;
  // Lists what the package holds.
  execFileSync('npm', ['pack', '--dry-run'], { cwd: DIST, stdio: 'inherit' });
  console.log(`Built ${id} in ${DIST}`);

  if (values.check) {
    // Release candidates don't count: the contract may change until its version is published.
    if (!published(manifest.name, PLUGIN_API_VERSION)) {
      console.log(`${PLUGIN_API_VERSION} is not on npm: its contract may still change.`);
      process.exit(0);
    }
    const changed = changedDeclarations(
      declarationsIn(DIST),
      publishedDeclarations(manifest.name, PLUGIN_API_VERSION),
    );
    if (changed.length > 0) {
      console.error(
        `The contract changed since ${PLUGIN_API_VERSION} was published (${changed.join(', ')}): raise PLUGIN_API_VERSION.`,
      );
      process.exit(1);
    }
    console.log(`The contract is ${PLUGIN_API_VERSION}'s, as published.`);
    process.exit(0);
  }

  if (published(manifest.name, manifest.version)) {
    console.log(`${id} is on npm already: raise PLUGIN_API_VERSION to publish changes.`);
    process.exit(values.publish ? 1 : 0);
  }
  if (manifest.version !== PLUGIN_API_VERSION && published(manifest.name, PLUGIN_API_VERSION)) {
    console.error(
      `${manifest.name}@${PLUGIN_API_VERSION} is on npm already, so a release candidate of it comes too late: raise PLUGIN_API_VERSION.`,
    );
    process.exit(1);
  }
  const tag = distTag(manifest.version);
  if (!values.publish) {
    console.log(`Not published: rerun with --publish to publish ${id} to npm as ${tag}.`);
    process.exit(0);
  }
  execFileSync(
    'npm',
    ['publish', '--access', 'public', '--tag', tag, ...(values.otp ? ['--otp', values.otp] : [])],
    { cwd: DIST, stdio: 'inherit' },
  );
  console.log(`Published ${id} as ${tag}.`);
}
