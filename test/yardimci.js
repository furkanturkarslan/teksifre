// Testler gerçek sunucuyu boş bir geçici veritabanıyla ayağa kaldırır ve HTTP üzerinden dener.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const kok = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ADRES = 'http://localhost:5055';
export const DEMO_PAROLA = 'Demo2026!Sifre';
export const UNI_PAROLA = 'Deneme2026!';
export const ISTEMCI = {
  id: 'teksifre-ornek', sir: 'yerel-gelistirme-sirri-teksifre-ornek-7f3a', donus: 'http://localhost:5101/api/auth/callback',
};

async function hazirOlunca(adres) {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(adres)).ok) return; } catch { /* henüz açılmadı */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${adres} açılmadı`);
}

export async function ortamiBaslat() {
  const gecici = fs.mkdtempSync(path.join(os.tmpdir(), 'teksifre-test-'));
  const env = {
    ...process.env, NODE_ENV: 'test', SAHTE_API_PORT: '4055', PORT: '5055', TEKSIFRE_ISSUER: ADRES,
    UNI_API_ADRESI: 'http://localhost:4055', DEMO_MODU: 'acik', IP_DAKIKADA_ISTEK: '500', ILK_YONETICI: '',
    VERITABANI: path.join(gecici, 'test.db'), ANAHTAR_DOSYASI: path.join(gecici, 'anahtar.json'),
  };
  const surecler = ['araclar/sahte-uni-api.js', 'src/sunucu.js'].map((d) => spawn(process.execPath, [d], { cwd: kok, env, stdio: 'ignore' }));
  await hazirOlunca('http://localhost:4055/health');
  await hazirOlunca(`${ADRES}/saglik`);
  return async () => {
    await Promise.all(surecler.map((s) => new Promise((r) => { s.once('exit', r); s.kill(); })));
    fs.rmSync(gecici, { recursive: true, force: true });
  };
}

/** Çerezleri tutan küçük bir tarayıcı. Yönlendirmeleri kendisi izlemez; testler adresi denetleyebilsin. */
export class Tarayici {
  cerezler = new Map();
  async iste(yol, { form, ...secenek } = {}) {
    const headers = { cookie: [...this.cerezler].map(([k, v]) => `${k}=${v}`).join('; '), ...secenek.headers };
    if (form) {
      Object.assign(secenek, { method: 'POST', body: new URLSearchParams({ _csrf: this.cerezler.get('teksifre_csrf') ?? '', ...form }) });
    }
    const y = await fetch(new URL(yol, ADRES), { redirect: 'manual', ...secenek, headers });
    for (const c of y.headers.getSetCookie()) {
      const [, ad, deger] = c.match(/^([^=]+)=([^;]*)/);
      if (!deger || /Expires=Thu, 01 Jan 1970/.test(c)) this.cerezler.delete(ad);
      else this.cerezler.set(ad, decodeURIComponent(deger));
    }
    return y;
  }
  async girisYap(kullanici, parola = DEMO_PAROLA, returnUrl = '/hesabim') {
    await this.iste('/giris');
    return this.iste('/giris', { form: { UserName: kullanici, Password: parola, returnUrl } });
  }
}

export function pkce() {
  const dogrulayici = crypto.randomBytes(32).toString('base64url');
  return { dogrulayici, meydan: crypto.createHash('sha256').update(dogrulayici).digest('base64url') };
}

export function yetkiAdresi(meydan, ek = {}) {
  const p = new URLSearchParams({
    client_id: ISTEMCI.id, redirect_uri: ISTEMCI.donus, response_type: 'code', scope: 'openid profile email roles kurum',
    state: 'durum-1', nonce: 'nonce-1', code_challenge: meydan, code_challenge_method: 'S256', ...ek,
  });
  return `/connect/authorize?${p}`;
}

export const tokenIste = (kod, dogrulayici, { sir = ISTEMCI.sir } = {}) => fetch(`${ADRES}/connect/token`, {
  method: 'POST',
  headers: { authorization: `Basic ${Buffer.from(`${ISTEMCI.id}:${sir}`).toString('base64')}` },
  body: new URLSearchParams({ grant_type: 'authorization_code', code: kod, redirect_uri: ISTEMCI.donus, code_verifier: dogrulayici }),
});
