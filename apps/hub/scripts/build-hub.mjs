import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const hubRoot = path.resolve(scriptDir, '..');

await build({
  entryPoints: [path.join(hubRoot, 'src', 'index.ts')],
  outfile: path.join(hubRoot, 'dist', 'index.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  external: ['node:*', 'zod'],
  sourcemap: true,
});
