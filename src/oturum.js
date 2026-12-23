// TekSifre oturumu (SSO oturumu) ve tek çıkış (back-channel logout).
// Tarayıcıya yalnızca rastgele, HttpOnly bir çerez gider; token tarayıcıda tutulmaz.

import crypto from 'node:crypto';
import { db, simdi } from './veritabani.js';
import { ayarlar } from './ayarlar.js';
import { kullaniciGetir } from './kullanicilar.js';
import { istemciBul } from './istemciler.js';
import { imzala } from './anahtarlar.js';
import { kaydet } from './denetim.js';

export const CEREZ = 'teksifre_oturum';
const ozet = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rastgele = (n = 32) => crypto.randomBytes(n).toString('base64url');

const cerezAyari = () => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: ayarlar.issuer.startsWith('https://'),
  path: '/',
  maxAge: ayarlar.oturumMutlakSaat * 3600 * 1000,
});

export function istekBilgisi(req) {
  return { ip: req.ip, tarayici: String(req.get('user-agent') ?? '').slice(0, 200) };
}

/** Başarılı girişten sonra oturum açar ve çerezi yazar. */
export function oturumAc(res, req, kullanici, { ikiAdimli = false } = {}) {
  const cerez = rastgele();
  const sid = rastgele(16);
  const { ip, tarayici } = istekBilgisi(req);
  db.prepare(`INSERT INTO oturumlar (sid, cerez_ozeti, kullanici_id, baslangic, son_islem, ip, tarayici, iki_adimli)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(sid, ozet(cerez), kullanici.id, simdi(), simdi(), ip, tarayici, ikiAdimli ? 1 : 0);
  res.cookie(CEREZ, cerez, cerezAyari());
  return sid;
}

function gecerliMi(o) {
  if (!o || o.bitis) return false;
  const t = simdi();
  if (t - o.baslangic > ayarlar.oturumMutlakSaat * 3600 * 1000) return false;
  if (t - o.son_islem > ayarlar.oturumBosDakika * 60 * 1000) return false;
  return true;
}

/** Her istekte çalışır: req.oturum ve req.kullanici doldurulur. */
export function oturumOku(req, _res, next) {
  const cerez = req.cookies?.[CEREZ];
  req.oturum = null;
  req.kullanici = null;
  if (cerez) {
    const o = db.prepare('SELECT * FROM oturumlar WHERE cerez_ozeti = ?').get(ozet(cerez));
    if (gecerliMi(o)) {
      const k = kullaniciGetir(o.kullanici_id);
      if (k?.aktif) {
        db.prepare('UPDATE oturumlar SET son_islem = ? WHERE sid = ?').run(simdi(), o.sid);
        req.oturum = o;
        req.kullanici = k;
      }
    }
  }
  next();
}

export const oturumGetir = (sid) => db.prepare('SELECT * FROM oturumlar WHERE sid = ?').get(sid);
export const oturumAcikMi = (sid) => gecerliMi(oturumGetir(sid));

export function istemciyiOturumaEkle(sid, clientId) {
  db.prepare('INSERT OR IGNORE INTO oturum_istemcileri (sid, client_id, ilk_giris) VALUES (?, ?, ?)').run(sid, clientId, simdi());
}

export function cerezSil(res) {
  res.clearCookie(CEREZ, { ...cerezAyari(), maxAge: undefined });
}

/** Back-channel logout: otomasyona imzalı logout_token gönderir. */
async function backchannelGonder(istemci, sid, sub) {
  const logoutToken = await imzala(
    { aud: istemci.clientId, sub, sid, jti: crypto.randomUUID(), events: { 'http://schemas.openid.net/event/backchannel-logout': {} } },
    { typ: 'logout+jwt', sure: 120 }
  );
  const y = await fetch(istemci.backchannelAdresi, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ logout_token: logoutToken }),
    signal: AbortSignal.timeout(2500),
    redirect: 'manual',
  });
  if (!y.ok) throw new Error(`HTTP ${y.status}`);
}

/**
 * Oturumu kapatır ve bu oturumla girilen BÜTÜN otomasyonlara back-channel bildirimi gönderir.
 * Bildirimler paralel gider; en çok ~2,5 sn beklenir.
 */
export async function oturumKapat(sid, neden, ip = null) {
  const o = oturumGetir(sid);
  if (!o || o.bitis) return { bildirilen: 0 };
  db.prepare('UPDATE oturumlar SET bitis = ? WHERE sid = ?').run(simdi(), sid);
  const k = kullaniciGetir(o.kullanici_id);
  const istemciler = db.prepare('SELECT client_id FROM oturum_istemcileri WHERE sid = ?').all(sid)
    .map((r) => istemciBul(r.client_id)).filter((i) => i?.backchannelAdresi);
  const sonuclar = await Promise.allSettled(istemciler.map((i) => backchannelGonder(i, sid, k.sub)));
  sonuclar.forEach((s, n) => {
    kaydet('backchannel_logout', s.status === 'fulfilled' ? 'basarili' : 'basarisiz', {
      kullanici: k.kullanici_adi, clientId: istemciler[n].clientId, ayrinti: s.status === 'rejected' ? s.reason?.message : null,
    });
  });
  kaydet('cikis', 'basarili', { kullanici: k.kullanici_adi, ip, ayrinti: `${neden}; ${istemciler.length} otomasyona bildirim` });
  return { bildirilen: istemciler.length };
}

export function aktifOturumlar(kullaniciId = null) {
  const sinir = simdi() - ayarlar.oturumMutlakSaat * 3600 * 1000;
  const bos = simdi() - ayarlar.oturumBosDakika * 60 * 1000;
  const sql = `SELECT o.*, k.kullanici_adi, k.ad, k.soyad,
      (SELECT GROUP_CONCAT(client_id, ', ') FROM oturum_istemcileri WHERE sid = o.sid) AS istemciler
    FROM oturumlar o JOIN kullanicilar k ON k.id = o.kullanici_id
    WHERE o.bitis IS NULL AND o.baslangic > ? AND o.son_islem > ? ${kullaniciId ? 'AND o.kullanici_id = ?' : ''}
    ORDER BY o.son_islem DESC`;
  return kullaniciId ? db.prepare(sql).all(sinir, bos, kullaniciId) : db.prepare(sql).all(sinir, bos);
}
