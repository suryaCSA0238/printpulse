import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'netlify-dist');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(srcPath, destPath);
    else fs.copyFileSync(srcPath, destPath);
  }
}

console.log('[Netlify Build] Building Customer, Provider, and Admin apps...');
execSync('npm run build', { cwd: ROOT, stdio: 'inherit' });

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// Copy portal launcher as root index.html
fs.copyFileSync(path.join(ROOT, 'server', 'src', 'portal.html'), path.join(OUT, 'index.html'));

// Copy each built SPA into its mounted subpath
copyDir(path.join(ROOT, 'apps', 'customer', 'dist'), path.join(OUT, 'customer'));
copyDir(path.join(ROOT, 'apps', 'provider', 'dist'), path.join(OUT, 'provider'));
copyDir(path.join(ROOT, 'apps', 'admin', 'dist'), path.join(OUT, 'admin'));

// Optional external backend proxy rule injected only when BACKEND_ORIGIN is set
const backendOrigin = (process.env.BACKEND_ORIGIN || '').trim().replace(/\/+$/, '');
const redirects = [];
if (backendOrigin) {
  redirects.push(`/api/*  ${backendOrigin}/api/:splat  200!`);
  console.log(`[Netlify Build] Proxying /api/* -> ${backendOrigin}/api/:splat`);
}
redirects.push('/customer/*  /customer/index.html  200');
redirects.push('/provider/*  /provider/index.html  200');
redirects.push('/admin/*  /admin/index.html  200');
fs.writeFileSync(path.join(OUT, '_redirects'), redirects.join('\n') + '\n');

console.log(`[Netlify Build] Unified bundle ready at ${OUT}`);
