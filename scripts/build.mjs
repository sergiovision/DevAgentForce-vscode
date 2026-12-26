// Bundles the extension host (Node, CommonJS) and the panel (browser, IIFE).
import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions[]} */
const builds = [
  {
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
  },
  {
    entryPoints: ['webview/main.tsx'],
    outfile: 'dist/webview/main.js',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': production ? '"production"' : '"development"' },
  },
];

for (const b of builds) {
  b.minify = production;
  b.sourcemap = production ? false : 'linked';
  b.logLevel = 'info';
  b.legalComments = production ? 'linked' : 'inline';
  if (watch) await (await esbuild.context(b)).watch();
  else await esbuild.build(b);
}
