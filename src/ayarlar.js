// Bütün ayarlar tek yerde. Değerler ortam değişkenlerinden (.env) okunur; yoksa yerel geliştirme varsayılanı kullanılır.
// Canlıda sır içeren hiçbir değer bu dosyaya yazılmaz.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const kok = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// .env dosyası varsa basitçe oku (ek paket gerekmesin diye).
const envDosyasi = path.join(kok, '.env');
if (fs.existsSync(envDosyasi)) {
  for (const satir of fs.readFileSync(envDosyasi, 'utf8').split(/\r?\n/)) {
    const m = satir.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const e = process.env;
const uretim = e.NODE_ENV === 'production';

export const ayarlar = {
  kok,
  uretim,
  port: Number(e.PORT ?? 5000),
  // issuer: uygulamaların "Authority" ayarıyla birebir aynı olmalı (sonda / yok).
  issuer: (e.TEKSIFRE_ISSUER ?? 'http://localhost:5000').replace(/\/+$/, ''),

  // Parola doğrulama kaynağı: üniversite API'si. Varsayılan: araclar/sahte-uni-api.js.
  uniApiAdresi: (e.UNI_API_ADRESI ?? 'http://localhost:4010').replace(/\/+$/, ''),
  uniApiAnahtari: e.UNI_API_ANAHTARI ?? '', // canlıda anahtar istenirse buraya (ortam değişkeni)

  // Demo modu: kitin test aracının beklediği demo kullanıcılar (parola Demo2026!Sifre). Canlıda KAPALI.
  demoModu: (e.DEMO_MODU ?? (uretim ? 'kapali' : 'acik')) === 'acik',

  // İlk TekSifre yöneticisi: bu e-postalar ilk girişte SistemYoneticisi rolünü alır (virgülle ayrılmış).
  ilkYoneticiler: (e.ILK_YONETICI ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),

  veritabani: e.VERITABANI ?? path.join(kok, 'data', 'teksifre.db'),
  anahtarDosyasi: e.ANAHTAR_DOSYASI ?? path.join(kok, 'data', 'imza-anahtari.json'),
  istemciKlasoru: e.ISTEMCI_KLASORU ?? path.join(kok, 'istemciler'),

  // Süreler
  oturumMutlakSaat: 8, // SSO oturumu en çok 8 saat
  oturumBosDakika: 60, // 60 dk hareketsizlikte kapanır
  kodSaniye: 60, // yetkilendirme kodu ömrü
  tokenSaniye: 600, // ID / access token ömrü (10 dk)

  // Kaba kuvvet koruması
  kilitDenemeSayisi: 5, // art arda 5 hatalı parola...
  kilitDakika: 15, // ...hesabı 15 dk kilitler
  ipDakikadaIstek: Number(e.IP_DAKIKADA_ISTEK ?? 30), // bir IP dakikada en çok 30 giriş denemesi (aşınca 429)

  // Kurum adresleri (kurallar.md §6.2)
  kurumAlanAdi: 'selcuk.edu.tr',
  ogrenciAlanAdi: 'ogr.selcuk.edu.tr',
};
