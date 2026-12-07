import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import { createNodeResolver, importX } from 'eslint-plugin-import-x';
import pluginVue from 'eslint-plugin-vue';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const server = './server/src';
const layers = (...names: string[]) => names.map((name) => `${server}/${name}`);

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/dist-native/',
    '**/coverage/',
    '**/cdk.out/',
    'desktop/out/',
    'desktop/release/',
    'mobile/www/',
    'mobile/android/',
    'mobile/release/',
    // A deployment's installed plugins (server/src/plugins/install.ts).
    'server/.plugins/',
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
  // Tests hand fakes to code that takes clients and databases.
  {
    files: ['**/*.test.ts'],
    rules: { '@typescript-eslint/no-unsafe-class-instance-assignment': 'off' },
  },
  {
    files: ['server/src/**/*.ts'],
    plugins: { 'import-x': importX },
    settings: { 'import-x/resolver-next': [createNodeResolver()] },
    rules: {
      'import-x/no-restricted-paths': [
        'error',
        {
          zones: [
            {
              target: `${server}/core`,
              from: layers('adapters', 'api', 'entrypoints', 'importer', 'plugins', 'telemetry'),
            },
            {
              target: `${server}/telemetry`,
              from: layers('core', 'db', 'adapters', 'api', 'entrypoints', 'importer', 'plugins'),
            },
            {
              target: `${server}/db`,
              from: layers('core', 'adapters', 'api', 'entrypoints', 'importer', 'plugins'),
            },
            {
              target: `${server}/adapters`,
              from: layers('api', 'entrypoints', 'importer', 'plugins'),
            },
            {
              target: `${server}/api`,
              from: layers('adapters', 'entrypoints', 'importer', 'plugins'),
            },
            {
              target: `${server}/importer`,
              from: layers('adapters', 'api', 'entrypoints', 'plugins'),
            },
            {
              target: `${server}/plugins`,
              from: layers('adapters', 'api', 'entrypoints', 'importer'),
            },
          ],
        },
      ],
    },
  },
  // The Docker image installs only `dependencies`; these are the Lambdas' devDependencies.
  {
    files: ['server/src/**/*.ts'],
    ignores: [
      'server/src/entrypoints/lambda/**',
      'server/src/adapters/{athena-archive-reader,ses-mail-transport,sns-notifier,sqs-job-queue}.ts',
      'server/src/**/*.test.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@aws-sdk/client-athena',
                '@aws-sdk/client-sesv2',
                '@aws-sdk/client-sns',
                '@aws-sdk/client-sqs',
                '@aws-sdk/client-ssm',
                '@fastify/aws-lambda',
                '**/athena-archive-reader.ts',
                '**/ses-mail-transport.ts',
                '**/sns-notifier.ts',
                '**/sqs-job-queue.ts',
              ],
              message:
                'Lambda only: the Docker image does not install it. Import it under entrypoints/lambda.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['server/src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['fastify', 'fastify/*', '@fastify/*', 'pg-boss', '@aws-sdk/*'],
              message: 'core must not depend on frameworks or cloud SDKs; use a port.',
            },
            {
              group: ['@newses/plugin-api', '@newses/plugin-api/*'],
              message:
                'Only server/src/plugins uses the plugin contract; core runs hooks through a port.',
            },
          ],
        },
      ],
    },
  },
  // CommonJS config files outside the TypeScript projects (electron-builder profiles).
  {
    files: ['**/*.cjs'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      sourceType: 'commonjs',
      globals: globals.node,
      parserOptions: { projectService: false },
    },
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  ...pluginVue.configs['flat/recommended'],
  // vue-tsc type-checks templates and scripts; type-aware lint rules cover the .ts files.
  { files: ['web/**/*.vue'], ...tseslint.configs.disableTypeChecked },
  {
    files: ['web/**/*.vue'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: ['.vue'],
        projectService: false,
      },
    },
    rules: { 'no-undef': 'off' },
  },
  {
    files: ['web/**/*.{ts,vue}'],
    languageOptions: { globals: globals.browser },
    rules: {
      'vue/multi-word-component-names': ['error', { ignores: ['App'] }],
      // Left and right don't flip with the document's direction; `ms-`, `me-`, `ps-`, and `pe-` do.
      'vue/no-restricted-class': ['error', '/^[mp][lr]-([a-z]{2,4}-)?(n?\\d+|auto)$/'],
      // UI text comes from web/src/locales; the attributes are this rule's, and Vuetify's for text.
      'vue/no-bare-strings-in-template': [
        'error',
        {
          attributes: {
            '/.+/': [
              'aria-label',
              'aria-placeholder',
              'aria-roledescription',
              'aria-valuetext',
              'hint',
              'label',
              'messages',
              'no-data-text',
              'placeholder',
              'subtitle',
              'text',
              'title',
            ],
            img: ['alt'],
          },
        },
      ],
    },
  },
  prettier,
);
