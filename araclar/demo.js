// Tek komutla deneme ortamı: sahte üniversite API'si + TekSifre + (kuruluysa) örnek otomasyon.
// Çalıştırma: npm run demo      Kapatma: Ctrl+C

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const kok = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surecler = [];
const baslat = (dosya, klasor = kok) => {
  const s = spawn(process.execPath, [dosya], {
    cwd: klasor, stdio: 'inherit',
    env: { ...process.env, UNI_API_ADRESI: 'http://localhost:4010', DEMO_MODU: 'acik' },
  });
  s.on('exit', () => kapat());
  surecler.push(s);
};
function kapat() {
  for (const s of surecler) if (s.exitCode === null) s.kill();
}
process.on('SIGINT', kapat);

baslat('araclar/sahte-uni-api.js');
baslat('src/sunucu.js');
if (fs.existsSync(path.join(kok, 'ornek-uygulama', 'node_modules'))) baslat('uygulama.js', path.join(kok, 'ornek-uygulama'));
else console.log('Örnek otomasyon kurulu değil. Kurmak için: npm install --prefix ornek-uygulama');
