// Builds the three content scripts one after another: see vite.content.config.ts.
import { build } from 'vite';

const mode = process.argv.includes('--test') ? 'test-build' : 'production';
for (const name of ['bootstrap', 'content', 'ui']) {
  process.env.FLOATAI_ENTRY = name;
  await build({ configFile: 'vite.content.config.ts', mode, logLevel: 'warn' });
}
