// Fails when the packaged .vsix carries source maps, tests, sources or secrets.
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const file = process.argv[2];
if (!file) throw new Error('usage: check-vsix.mjs <file.vsix>');
const buf = readFileSync(file);

// Minimal ZIP central-directory reader (no dependency).
const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
const count = buf.readUInt16LE(eocd + 10);
let off = buf.readUInt32LE(eocd + 16);
const entries = [];
for (let i = 0; i < count; i++) {
  const nameLen = buf.readUInt16LE(off + 28);
  const extraLen = buf.readUInt16LE(off + 30);
  const commentLen = buf.readUInt16LE(off + 32);
  const method = buf.readUInt16LE(off + 10);
  const csize = buf.readUInt32LE(off + 20);
  const local = buf.readUInt32LE(off + 42);
  const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
  entries.push({ name, method, csize, local });
  off += 46 + nameLen + extraLen + commentLen;
}

const forbidden = [
  [/\.map$/i, 'source map'],
  [/^extension\/(src|test|webview|scripts|out|\.github|node_modules|\.vscode-test)\//, 'source, test or tooling folder'],
  [/\.(ts|tsx)$/i, 'TypeScript source'],
  [/(^|\/)\.env/i, 'env file'],
  [/\.(pem|key|p12|pfx)$/i, 'key file'],
];
const problems = [];
for (const e of entries) {
  for (const [re, why] of forbidden) if (re.test(e.name)) problems.push(`${e.name}: ${why}`);
  if (/\.(js|json|md|txt|html|css)$/i.test(e.name)) {
    const nameLen = buf.readUInt16LE(e.local + 26);
    const extraLen = buf.readUInt16LE(e.local + 28);
    const start = e.local + 30 + nameLen + extraLen;
    const raw = buf.subarray(start, start + e.csize);
    const text = (e.method === 8 ? inflateRawSync(raw) : raw).toString('utf8');
    if (/\bdf[et]_[A-Za-z0-9_-]{16,}/.test(text)) problems.push(`${e.name}: looks like a DevAgentForce token`);
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) problems.push(`${e.name}: private key`);
    if (/sourceMappingURL=/.test(text) && e.name.endsWith('.js')) problems.push(`${e.name}: source map reference`);
  }
}
if (problems.length) {
  console.error(`check-vsix: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-vsix: ${entries.length} files, no source maps, sources, tests or secrets.`);
