import { describe, expect, it } from 'vitest';
import {
  changedDeclarations,
  declarationImports,
  distTag,
  packageVersion,
  publishManifest,
} from './publish.ts';

describe('publishManifest', () => {
  it('versions the package and points its exports at the built files', () => {
    const manifest = publishManifest(
      {
        name: '@newses/plugin-api',
        private: true,
        description: 'The contract',
        license: 'AGPL-3.0-or-later',
        exports: { '.': './src/index.ts', './testing': './src/testing.ts' },
        scripts: { typecheck: 'tsc' },
        peerDependencies: { zod: '^4.6.7' },
        devDependencies: { zod: '^4.6.7' },
      },
      '0.1.0',
    );
    expect(manifest).toMatchObject({
      name: '@newses/plugin-api',
      version: '0.1.0',
      type: 'module',
      exports: {
        '.': { types: './index.d.ts', default: './index.js' },
        './testing': { types: './testing.d.ts', default: './testing.js' },
      },
      peerDependencies: { zod: '^4.6.7' },
    });
    expect(manifest).not.toHaveProperty('private');
    expect(manifest).not.toHaveProperty('scripts');
    expect(manifest).not.toHaveProperty('devDependencies');
  });
});

describe('declarationImports', () => {
  it('imports declarations by .js, as the JavaScript does', () => {
    expect(
      declarationImports(`import { type A } from './index.ts';\nimport { z } from 'zod';`),
    ).toBe(`import { type A } from './index.js';\nimport { z } from 'zod';`);
  });
});

describe('packageVersion', () => {
  it('is the API version, or a release candidate of it', () => {
    expect(packageVersion(undefined, '0.1.5')).toBe('0.1.5');
    expect(packageVersion('0.1.5', '0.1.5')).toBe('0.1.5');
    expect(packageVersion('0.1.5-rc.1', '0.1.5')).toBe('0.1.5-rc.1');
    expect(packageVersion('0.1.5-rc.12', '0.1.5')).toBe('0.1.5-rc.12');
  });

  it('refuses a version the code is not', () => {
    for (const version of ['0.1.4', '0.1.6', '0.1.4-rc.1', '0.1.5-rc.0', '0.1.5-beta.1', 'v0.1.5'])
      expect(() => packageVersion(version, '0.1.5')).toThrow(/PLUGIN_API_VERSION 0\.1\.5/);
  });
});

describe('distTag', () => {
  it('sends release candidates to next', () => {
    expect(distTag('0.1.5')).toBe('latest');
    expect(distTag('0.1.5-rc.1')).toBe('next');
  });
});

describe('changedDeclarations', () => {
  it('lists the files that differ, were added, or were removed', () => {
    expect(
      changedDeclarations(
        { 'index.d.ts': 'a', 'testing.d.ts': 'b', 'new.d.ts': 'c' },
        { 'index.d.ts': 'a', 'testing.d.ts': 'B', 'old.d.ts': 'd' },
      ),
    ).toEqual(['new.d.ts', 'old.d.ts', 'testing.d.ts']);
    expect(changedDeclarations({ 'index.d.ts': 'a' }, { 'index.d.ts': 'a' })).toEqual([]);
  });
});
