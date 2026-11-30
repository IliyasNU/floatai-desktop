// Bundles the main process and the preload scripts. Preloads run sandboxed, so each is one CommonJS file.
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'], sourcemap: false, logLevel: 'warning' };

await build({ ...common, entryPoints: [join(root, 'src/main/index.ts')], outfile: join(root, 'out/main/index.js') });
await build({ ...common, entryPoints: [join(root, 'src/preload/chat.ts')], outfile: join(root, 'out/preload/chat.js') });
await build({ ...common, entryPoints: [join(root, 'src/preload/capture.ts')], outfile: join(root, 'out/preload/capture.js') });
console.log('Built out/main and out/preload');
