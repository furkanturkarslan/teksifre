// İstemciler = TekSifre'ye bağlanan otomasyonlar (SDS, Staj, Etik Kurul ...).
// Kayıt biçimi kitteki teksifre-istemci.json ile aynıdır; istemciler/ klasöründeki her .json açılışta okunur.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, simdi } from './veritabani.js';
import { ayarlar } from './ayarlar.js';
import { demoKullaniciEkle } from './kullanicilar.js';

export const DESTEKLENEN_KAPSAMLAR = ['openid', 'profile', 'email', 'roles', 'kurum'];
const ozet = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function satirdanIstemci(r) {
  if (!r) return null;
  return {
    clientId: r.client_id,
    ad: r.ad,
    aciklama: r.aciklama,
    ikon: r.ikon,
    tur: r.tur,
    anaSayfa: r.ana_sayfa,
    girisDonusAdresleri: JSON.parse(r.giris_donus),
    cikisDonusAdresleri: JSON.parse(r.cikis_donus),
    backchannelAdresi: r.backchannel,
    rolSorguAdresi: r.rol_sorgu,
    kapsamlar: r.kapsamlar.split(/\s+/).filter(Boolean),
    izinliRoller: JSON.parse(r.izinli_roller),
    aktif: !!r.aktif,
    sirOzeti: r.sir_ozeti,
    kaynakDosya: r.kaynak_dosya,
    guncelleme: r.guncelleme,
  };
}

export const istemciBul = (clientId) =>
  satirdanIstemci(db.prepare('SELECT * FROM istemciler WHERE client_id = ?').get(String(clientId ?? '')));

export const tumIstemciler = () => db.prepare('SELECT * FROM istemciler ORDER BY ad').all().map(satirdanIstemci);

/** İstemci sırrını sabit sürede karşılaştırır (zamanlama saldırısına karşı). */
export function sirDogruMu(istemci, sir) {
  if (!istemci?.sirOzeti || typeof sir !== 'string') return false;
  const a = Buffer.from(istemci.sirOzeti, 'hex');
  const b = Buffer.from(ozet(sir), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Kullanıcı bu otomasyona girebilir mi? (izinliRoller boşsa herkes) */
export function erisimVarMi(istemci, roller) {
  if (!istemci.izinliRoller.length) return true;
  return istemci.izinliRoller.some((r) => r !== 'SistemYoneticisi' && roller.includes(r));
}

export function aktiflikDegistir(clientId, aktif) {
  db.prepare('UPDATE istemciler SET aktif = ?, guncelleme = ? WHERE client_id = ?').run(aktif ? 1 : 0, simdi(), clientId);
}

const kaydetSql = db.prepare(`
INSERT INTO istemciler (client_id, ad, aciklama, ikon, tur, sir_ozeti, ana_sayfa, giris_donus, cikis_donus,
                        backchannel, rol_sorgu, kapsamlar, izinli_roller, kaynak_dosya, guncelleme)
VALUES (@client_id, @ad, @aciklama, @ikon, @tur, @sir_ozeti, @ana_sayfa, @giris_donus, @cikis_donus,
        @backchannel, @rol_sorgu, @kapsamlar, @izinli_roller, @kaynak_dosya, @guncelleme)
ON CONFLICT(client_id) DO UPDATE SET ad=excluded.ad, aciklama=excluded.aciklama, ikon=excluded.ikon, tur=excluded.tur,
  sir_ozeti=excluded.sir_ozeti, ana_sayfa=excluded.ana_sayfa, giris_donus=excluded.giris_donus,
  cikis_donus=excluded.cikis_donus, backchannel=excluded.backchannel, rol_sorgu=excluded.rol_sorgu,
  kapsamlar=excluded.kapsamlar, izinli_roller=excluded.izinli_roller, kaynak_dosya=excluded.kaynak_dosya,
  guncelleme=excluded.guncelleme`);

/** istemciler/*.json dosyalarını okur ve veritabanına yazar. */
export function istemcileriYukle() {
  if (!fs.existsSync(ayarlar.istemciKlasoru)) return [];
  const yuklenen = [];
  for (const dosya of fs.readdirSync(ayarlar.istemciKlasoru).filter((f) => f.endsWith('.json'))) {
    const tam = path.join(ayarlar.istemciKlasoru, dosya);
    let json;
    try {
      json = JSON.parse(fs.readFileSync(tam, 'utf8'));
    } catch (e) {
      console.error(`[istemci] ${dosya} okunamadı: ${e.message}`);
      continue;
    }
    const i = json.istemci;
    if (!i?.clientId || !/^[a-z0-9-]+$/.test(i.clientId)) {
      console.error(`[istemci] ${dosya}: clientId eksik ya da kurala uymuyor (küçük harf, rakam, tire)`);
      continue;
    }
    if (i.izinliRoller?.includes('SistemYoneticisi')) {
      console.error(`[istemci] ${dosya}: SistemYoneticisi izinli roller listesine yazılamaz (kurallar §2.1)`);
      continue;
    }
    const kapsamlar = (i.kapsamlar ?? 'openid profile email roles kurum').split(/\s+/).filter((k) => DESTEKLENEN_KAPSAMLAR.includes(k));
    // Sır: dosyadaki yerel sır ya da canlıda ortam değişkeni TEKSIFRE_SIR_<CLIENT_ID>
    const ortamSiri = process.env[`TEKSIFRE_SIR_${i.clientId.toUpperCase().replace(/-/g, '_')}`];
    const sir = ortamSiri ?? i.sir;
    kaydetSql.run({
      client_id: i.clientId,
      ad: i.ad ?? i.clientId,
      aciklama: i.aciklama ?? '',
      ikon: i.ikon ?? 'app',
      tur: i.tur === 'acik' ? 'acik' : 'gizli',
      sir_ozeti: sir ? ozet(sir) : null,
      ana_sayfa: i.anaSayfa ?? null,
      giris_donus: JSON.stringify(i.girisDonusAdresleri ?? []),
      cikis_donus: JSON.stringify(i.cikisDonusAdresleri ?? []),
      backchannel: i.backchannelAdresi ?? null,
      rol_sorgu: i.rolSorguAdresi ?? null,
      kapsamlar: kapsamlar.join(' '),
      izinli_roller: JSON.stringify(i.izinliRoller ?? []),
      kaynak_dosya: dosya,
      guncelleme: simdi(),
    });
    for (const r of json.yeniRoller ?? []) {
      if (/^[A-Z][A-Za-z0-9]{2,49}$/.test(r.kod)) {
        db.prepare('INSERT OR IGNORE INTO roller (kod, ad, aciklama, tur) VALUES (?, ?, ?, ?)').run(
          r.kod, r.ad ?? r.kod, r.aciklama ?? '', 'uygulama_yoneticisi');
      }
    }
    if (ayarlar.demoModu) for (const k of json.demoKullanicilar ?? []) demoKullaniciEkle(k);
    yuklenen.push(i.clientId);
  }
  return yuklenen;
}
