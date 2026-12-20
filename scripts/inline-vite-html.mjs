import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [, , distDirArg, outHtmlArg] = process.argv;
if (!distDirArg || !outHtmlArg) {
  console.error('Usage: node scripts/inline-vite-html.mjs <distDir> <outHtml>');
  process.exit(1);
}

const distDir = resolve(distDirArg);
let html = readFileSync(join(distDir, 'index.html'), 'utf8');

html = html.replace(
  /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi,
  (_match, href) => {
    const clean = href.replace(/^\//, '');
    const css = readFileSync(join(distDir, clean), 'utf8');
    return `<style>\n${css}\n</style>`;
  },
);

html = html.replace(
  /<script\b[^>]*type=["']module["'][^>]*src=["']([^"']+)["'][^>]*><\/script>/gi,
  (_match, src) => {
    const clean = src.replace(/^\//, '');
    const js = readFileSync(join(distDir, clean), 'utf8');
    return `<script type="module">\n${js}\n</script>`;
  },
);

writeFileSync(resolve(outHtmlArg), html, 'utf8');
