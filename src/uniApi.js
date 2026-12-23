// Üniversite API istemcisi (sürüm 2.1.0).
// Uçlar: POST /hesap/dogrula, GET /ogrenci/{no}, GET /danisman/{eposta}, GET /ayarlar, GET /health
// NOT: Parola yalnızca /hesap/dogrula isteğinin gövdesinde gider; hiçbir yere yazılmaz, loglanmaz.

import { ayarlar } from './ayarlar.js';

const ZAMAN_ASIMI_MS = 5000;

export class ServisHatasi extends Error {}

async function istek(yol, secenek = {}) {
  const basliklar = { accept: 'application/json', ...(secenek.headers ?? {}) };
  if (ayarlar.uniApiAnahtari) basliklar['x-api-key'] = ayarlar.uniApiAnahtari;
  let y;
  try {
    y = await fetch(ayarlar.uniApiAdresi + yol, { ...secenek, headers: basliklar, signal: AbortSignal.timeout(ZAMAN_ASIMI_MS) });
  } catch (e) {
    throw new ServisHatasi(`Üniversite API'sine ulaşılamadı (${e.name})`);
  }
  if (y.status === 404) return null;
  if (!y.ok) throw new ServisHatasi(`Üniversite API ${yol.split('/')[1]} ucu ${y.status} döndü`);
  return y.json();
}

/** E-posta + parola doğru mu? true / false. Servis yoksa ServisHatasi fırlatır. */
export async function hesapDogrula(eposta, sifre) {
  const sonuc = await istek('/hesap/dogrula', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ eposta, sifre }),
  });
  return sonuc?.dogrulandi === true;
}

export const ogrenciGetir = (no) => istek(`/ogrenci/${encodeURIComponent(no)}`);
export const danismanGetir = (eposta) => istek(`/danisman/${encodeURIComponent(eposta)}`);
export const saglik = () => istek('/health');

// /ayarlar (bölümler ve bölüm başkanları) sık değişmez: 10 dakika önbellekte tutulur.
let ayarOnbellek = null;
export async function bolumAyarlari() {
  if (ayarOnbellek && Date.now() - ayarOnbellek.zaman < 10 * 60 * 1000) return ayarOnbellek.veri;
  const veri = await istek('/ayarlar');
  ayarOnbellek = { veri, zaman: Date.now() };
  return veri;
}

/** "ÇELİK" → "Çelik" (Türkçe kurallarıyla) */
export function buyukHarfDuzelt(s = '') {
  return s.toLocaleLowerCase('tr').replace(/(^|[\s-])(\p{L})/gu, (_m, a, b) => a + b.toLocaleUpperCase('tr'));
}

const UNVANLAR = ['Prof. Dr.', 'Doç. Dr.', 'Dr. Öğr. Üyesi', 'Öğr. Gör. Dr.', 'Öğr. Gör.', 'Arş. Gör. Dr.', 'Arş. Gör.', 'Dr.'];

/** "Doç. Dr. Ayşe YILMAZ" → { unvan: 'Doç. Dr.', ad: 'Ayşe', soyad: 'YILMAZ' } */
export function unvanAdSoyadAyir(metin = '') {
  let kalan = metin.trim();
  let unvan = null;
  for (const u of UNVANLAR) {
    if (kalan.toLocaleLowerCase('tr').startsWith(u.toLocaleLowerCase('tr'))) {
      unvan = u;
      kalan = kalan.slice(u.length).trim();
      break;
    }
  }
  const parcalar = kalan.split(/\s+/).map(buyukHarfDuzelt);
  const soyad = parcalar.length > 1 ? parcalar.pop() : '';
  return { unvan, ad: parcalar.join(' '), soyad };
}
