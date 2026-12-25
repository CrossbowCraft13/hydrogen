import { build } from 'esbuild';
import { rmSync } from 'node:fs';

rmSync('dist/main', { recursive: true, force: true });
const common = { bundle: true, platform: 'node', target: 'node24', format: 'cjs', external: ['electron', 'koffi'], logLevel: 'info' };
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.cjs' });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/main/preload.cjs' });
await build({ ...common, entryPoints: ['src/main/studio/mcp.ts'], outfile: 'dist/main/studio-mcp.cjs' });
