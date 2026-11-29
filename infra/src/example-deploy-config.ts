import { readFileSync } from 'node:fs';

/** What tests put in place of the example's `<your-domain>`: `.invalid` never resolves. */
export const EXAMPLE_DOMAIN = 'newses.invalid';

/** `deploy.config.example.json` as written, its placeholders left for the deployer to replace. */
export const exampleDeployConfigText = () =>
  readFileSync(new URL('../deploy.config.example.json', import.meta.url), 'utf8');

/** The example config as tests synthesise it, its placeholders filled in. */
export const filledExampleDeployConfig = () =>
  exampleDeployConfigText().replaceAll('<your-domain>', EXAMPLE_DOMAIN);
