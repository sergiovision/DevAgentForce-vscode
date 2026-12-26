// Bundles the integration test launcher and the in-VS Code suite to out/.
import * as esbuild from 'esbuild';

const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node20', sourcemap: 'inline', logLevel: 'info' };
await esbuild.build({ ...common, entryPoints: ['test/integration/runTest.ts'], outfile: 'out/test/integration/runTest.js', external: ['@vscode/test-electron'] });
await esbuild.build({ ...common, entryPoints: ['test/integration/suite/index.ts'], outfile: 'out/test/integration/suite/index.js', external: ['vscode'] });
