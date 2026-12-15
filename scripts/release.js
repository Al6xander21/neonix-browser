// Pubblica una nuova versione di Neonix su GitHub Releases.
// Uso:  npm run release            (alza la versione: 1.0.3 -> 1.0.4)
//       npm run release -- minor   (1.0.3 -> 1.1.0)
//
// Serve GitHub CLI con accesso fatto una volta:  gh auth login
// Neonix installati con il Setup trovano la nuova versione e mostrano "Aggiorna Neonix".
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkgFile = path.join(root, 'package.json');
const REPO_NAME = 'neonix-browser';

const run = (cmd, opts = {}) => execSync(cmd, { cwd: root, stdio: 'inherit', windowsHide: true, ...opts });
const out = (cmd) => execSync(cmd, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString().trim();
const fail = (msg) => { console.error(`\n✖ ${msg}\n`); process.exit(1); };

// 1. GitHub CLI e accesso
try { out('gh --version'); } catch { fail('GitHub CLI non trovata. Installala con:  winget install GitHub.cli'); }
let token;
try { token = out('gh auth token'); } catch { fail('Non hai fatto l\'accesso a GitHub. Esegui:  gh auth login'); }
const owner = out('gh api user --jq .login');

// 2. Repository pubblico (serve pubblico perché Neonix scarichi gli aggiornamenti senza password)
let repoExists = true;
try { out(`gh repo view ${owner}/${REPO_NAME} --json name`); } catch { repoExists = false; }
if (!repoExists) {
  console.log(`→ Creo il repository pubblico ${owner}/${REPO_NAME}`);
  run(`gh repo create ${REPO_NAME} --public --description "Neonix — browser gaming con adblock integrato"`);
}

// 3. Configurazione di pubblicazione e nuova versione
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
// Neonix legge latest.yml direttamente dall'ultima release: è aggiornato appena la release è
// pubblicata (l'elenco delle release che usa il metodo "github" arriva con minuti di ritardo).
pkg.build.publish = [{ provider: 'generic', url: `https://github.com/${owner}/${REPO_NAME}/releases/latest/download` }];
const bump = ['major', 'minor', 'patch'].includes(process.argv[2]) ? process.argv[2] : 'patch';
const [ma, mi, pa] = pkg.version.split('.').map(Number);
pkg.version = bump === 'major' ? `${ma + 1}.0.0` : bump === 'minor' ? `${ma}.${mi + 1}.0` : `${ma}.${mi}.${pa + 1}`;
fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
console.log(`→ Nuova versione: ${pkg.version}`);

// 4. Codice sorgente su GitHub (facoltativo ma utile: tiene la storia delle versioni)
try {
  if (!fs.existsSync(path.join(root, '.git'))) {
    run('git init -b main');
    run(`git remote add origin https://github.com/${owner}/${REPO_NAME}.git`);
  }
  run('git add -A');
  // Identità del commit: il tuo nome GitHub con l'email anonima "noreply" di GitHub.
  run(`git -c user.name=${owner} -c user.email=${owner}@users.noreply.github.com commit -m "Neonix ${pkg.version}" --allow-empty`);
  run('gh auth setup-git');
  run('git push -u origin main');
} catch {
  console.warn('⚠ Push del codice non riuscito: continuo comunque con la pubblicazione dell\'installer.');
}

// 5. Build dell'installer + latest.yml (il file che Neonix legge per sapere se c'è un aggiornamento)
run('npx electron-builder --win nsis --publish never');
const dist = path.join(root, 'dist');
const files = [`Neonix-Setup-${pkg.version}.exe`, `Neonix-Setup-${pkg.version}.exe.blockmap`, 'latest.yml'].map((f) => path.join(dist, f));
for (const f of files) if (!fs.existsSync(f)) fail(`File mancante dopo la build: ${f}`);

// 6. Pubblicazione su GitHub Releases (un solo caricamento, niente doppioni)
const tag = `v${pkg.version}`;
const quoted = files.map((f) => `"${f}"`).join(' ');
let releaseExists = true;
try { out(`gh release view ${tag} -R ${owner}/${REPO_NAME} --json tagName`); } catch { releaseExists = false; }
if (releaseExists) {
  run(`gh release upload ${tag} ${quoted} --clobber -R ${owner}/${REPO_NAME}`);
} else {
  run(`gh release create ${tag} ${quoted} -R ${owner}/${REPO_NAME} --title "Neonix ${pkg.version}" --notes "Scarica e installa Neonix-Setup-${pkg.version}.exe. Se Neonix è già installato si aggiorna da solo."`);
}
console.log(`\n✔ Neonix ${pkg.version} pubblicato: https://github.com/${owner}/${REPO_NAME}/releases/tag/${tag}\n`);
