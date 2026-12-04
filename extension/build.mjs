import { build } from 'esbuild';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { readdir, unlink } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';

const ALWAYS_FORBIDDEN = [
  { name: 'XMLHttpRequest', regex: /\bXMLHttpRequest\b/ },
  { name: 'navigator.sendBeacon', regex: /\bsendBeacon\b/ },
  { name: 'WebSocket', regex: /\bWebSocket\b/ },
  { name: 'EventSource', regex: /\bEventSource\b/ },
  { name: 'chrome.webRequest', regex: /\bchrome\.webRequest\b/ },
  { name: 'chrome.declarativeNetRequest', regex: /\bchrome\.declarativeNetRequest\b/ },
];

const NON_BG_FORBIDDEN = [
  { name: 'fetch()', regex: /\bfetch\s*\(/ },
];

function collectSourceFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

function assertNoForbiddenNetworkCode() {
  const files = collectSourceFiles('src');
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    const rel = relative('src', file).replace(/\\/g, '/');
    const rules = rel === 'background.ts' ? ALWAYS_FORBIDDEN : [...ALWAYS_FORBIDDEN, ...NON_BG_FORBIDDEN];
    for (const rule of rules) {
      if (rule.regex.test(content)) {
        throw new Error(`通信禁止ガード違反 (${rule.name}): ${file}`);
      }
    }
  }
  console.log(`✓ 通信禁止ガード通過 (${files.length} files checked)`);
}

assertNoForbiddenNetworkCode();

const { metafile } = await build({
  entryPoints: {
    dashboard: 'src/dashboard.tsx',
    panel: 'src/panel.tsx',
    settings: 'src/settings.tsx',
    background: 'src/background.ts',
    devtools: 'src/devtools.ts',
  },
  bundle: true,
  outdir: 'runtime',
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  splitting: true,
  minify: true,
  metafile: true,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});

const outputs = new Set(Object.keys(metafile.outputs).map(path => basename(path)));
for (const file of await readdir('runtime')) {
  if (/^chunk-[A-Z0-9]+\.js$/.test(file) && !outputs.has(file)) {
    await unlink(`runtime/${file}`);
  }
}

await build({
  entryPoints: {
    'fdi-overlay': 'src/fdi-overlay.tsx',
  },
  bundle: true,
  outdir: 'runtime',
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  minify: true,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});

