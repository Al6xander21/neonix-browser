// Firma VMP (Verified Media Path) con il servizio EVS di castlabs.
// Netflix, Prime Video, Disney+ ecc. accettano il DRM Widevine solo da app firmate VMP.
// Viene eseguito da electron-builder dopo aver preparato l'app (afterPack).
//
// Configurazione una tantum (account gratuito):
//   py -m pip install --upgrade castlabs-evs
//   py -m castlabs_evs.account signup     (oppure: reauth, se l'account esiste già)
const { execFileSync } = require('child_process');

exports.default = async function vmpSign(context) {
  if (context.electronPlatformName !== 'win32') return;
  const python = process.platform === 'win32' ? 'py' : 'python3';
  try {
    execFileSync(python, ['-m', 'castlabs_evs.vmp', 'sign-pkg', context.appOutDir], { stdio: 'inherit' });
    console.log('✔ Firma VMP eseguita: Netflix, Prime Video e simili possono riprodurre i contenuti protetti.');
  } catch (err) {
    console.warn('\n⚠ Firma VMP non eseguita (strumento castlabs-evs o account EVS non configurati).');
    console.warn('  L\'app funziona, ma Netflix/Prime Video potrebbero rifiutare i contenuti protetti.');
    console.warn('  Configura: py -m pip install --upgrade castlabs-evs  e  py -m castlabs_evs.account signup\n');
  }
};
