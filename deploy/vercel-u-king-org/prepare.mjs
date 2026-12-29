// Prepare a fresh local directory. Keep the release pipeline's signed manifest authoritative.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('../../website/', import.meta.url));
const files = execFileSync('git', ['ls-files', '-z', '--', '.'], { cwd: site, encoding: 'utf8' });
const out = mkdtempSync(join(tmpdir(), 'uking-mirror-'));
for (const file of files.split('\0')) {
  if (file === 'version.json') continue;
  if (!/\.(html|css|js|json|png|svg|webp|xml)$/.test(file) && !['install-mac.sh', 'dl.ps1'].includes(file)) continue;
  const target = join(out, 'public', file);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(site, file), target);
}
copyFileSync(new URL('./vercel.json', import.meta.url), join(out, 'vercel.json'));
console.log(out);
