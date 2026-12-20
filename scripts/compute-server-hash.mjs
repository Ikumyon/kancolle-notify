import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

function collectFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectFiles(full, out);
    } else if (st.isFile()) {
      out.push(full);
    }
  }
  return out;
}

const root = process.cwd();
const targets = ['apps/server/src', 'packages/contract/src'];
const files = targets.flatMap((t) => collectFiles(join(root, t)));
files.sort((a, b) => {
  const pa = relative(root, a).split(sep).join('/');
  const pb = relative(root, b).split(sep).join('/');
  return pa.localeCompare(pb);
});

const hash = createHash('sha256');
for (const file of files) {
  const rel = relative(root, file).split(sep).join('/');
  hash.update(rel);
  hash.update('\0');
  hash.update(readFileSync(file));
  hash.update('\0');
}

process.stdout.write(hash.digest('hex').slice(0, 16));
