// Kullanıcı portalı: /hesabim (ana ekran, otomasyon kartları), oturumlar, iki adımlı doğrulama ayarı.

import express from 'express';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { db } from './veritabani.js';
import { rolleriGetir, kullaniciGetir } from './kullanicilar.js';
import { tumIstemciler, erisimVarMi } from './istemciler.js';
import { aktifOturumlar, oturumKapat, oturumGetir } from './oturum.js';
import { imzala } from './anahtarlar.js';
import { asenkron, csrfDenetle, onbellekYok } from './guvenlik.js';
import { kaydet } from './denetim.js';

export const portal = express.Router();
const form = express.urlencoded({ extended: false });

export function girisGerekli(req, res, next) {
  if (!req.oturum) return res.redirect(302, `/giris?returnUrl=${encodeURIComponent(req.originalUrl)}`);
  next();
}

// Rol sorgusu (kit v0.4.0): kartta kullanıcının o otomasyondaki rolünü göstermek için otomasyona sorulur.
// Yalnızca gösterim içindir; yetki denetimi otomasyonda kalır. 60 sn önbellek, 1,5 sn zaman aşımı.
const rolOnbellek = new Map();
async function rolSor(istemci, sub) {
  if (!istemci.rolSorguAdresi) return { bilinmiyor: true };
  const anahtar = `${istemci.clientId}|${sub}`;
  const o = rolOnbellek.get(anahtar);
  if (o && o.zaman > Date.now() - 60000) return o.sonuc;
  let sonuc = { bilinmiyor: true };
  try {
    const belirtec = await imzala({ sub, aud: `urn:teksifre:rol-sorgusu:${istemci.clientId}` }, { typ: 'role-query+jwt', sure: 120 });
    const y = await fetch(istemci.rolSorguAdresi, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ role_query_token: belirtec }),
      signal: AbortSignal.timeout(1500),
    });
    if (y.status === 200) {
      const j = await y.json();
      sonuc = j.erisim === false ? { kayitYok: true } : { roller: Array.isArray(j.roller) ? j.roller.slice(0, 5) : [] };
    }
  } catch { /* otomasyon kapalıysa kart rol bilgisi olmadan gösterilir */ }
  rolOnbellek.set(anahtar, { zaman: Date.now(), sonuc });
  return sonuc;
}

portal.get('/', (req, res) => res.redirect(302, req.oturum ? '/hesabim' : '/giris'));

portal.get('/hesabim', onbellekYok, girisGerekli, asenkron(async (req, res) => {
  const k = req.kullanici;
  const roller = rolleriGetir(k);
  const izinli = tumIstemciler().filter((i) => i.aktif && erisimVarMi(i, roller));
  const kartlar = (await Promise.all(izinli.map(async (i) => ({ istemci: i, rol: await rolSor(i, k.sub) }))))
    .filter((x) => !x.rol.kayitYok);
  const roltanimlari = Object.fromEntries(db.prepare('SELECT kod, ad FROM roller').all().map((r) => [r.kod, r.ad]));
  const oturumlar = aktifOturumlar(k.id);
  res.render('hesabim', { k, roller, roltanimlari, kartlar, oturumSayisi: oturumlar.length, sekme: 'ana' });
}));

portal.get('/hesabim/oturumlar', onbellekYok, girisGerekli, (req, res) => {
  const oturumlar = aktifOturumlar(req.kullanici.id);
  res.render('oturumlar', { k: req.kullanici, oturumlar, buOturum: req.oturum.sid, sekme: 'oturumlar' });
});

portal.post('/hesabim/oturumlar/kapat', form, csrfDenetle, girisGerekli, asenkron(async (req, res) => {
  const hedef = String(req.body.sid ?? '');
  const liste = hedef === 'digerleri'
    ? aktifOturumlar(req.kullanici.id).filter((o) => o.sid !== req.oturum.sid).map((o) => o.sid)
    : [hedef];
  for (const sid of liste) {
    const o = oturumGetir(sid);
    if (o && o.kullanici_id === req.kullanici.id) await oturumKapat(sid, 'kullanıcı oturumu uzaktan kapattı', req.ip);
  }
  res.redirect(302, '/hesabim/oturumlar');
}));

portal.get('/hesabim/guvenlik', onbellekYok, girisGerekli, asenkron(async (req, res) => {
  const k = req.kullanici;
  let kurulum = null;
  if (!k.totp_acik) {
    // Yeni sır üretilir ama kod doğrulanana kadar etkin olmaz.
    const sir = k.totp_sirri ?? authenticator.generateSecret();
    if (!k.totp_sirri) db.prepare('UPDATE kullanicilar SET totp_sirri = ? WHERE id = ?').run(sir, k.id);
    const uri = authenticator.keyuri(k.eposta, 'TekSifre - Selçuk Üniversitesi', sir);
    kurulum = { sir, qr: await QRCode.toDataURL(uri, { margin: 1, width: 200 }) };
  }
  res.render('guvenlik', { k, kurulum, hata: null, bilgi: req.query.ok ? 'İki adımlı doğrulama açıldı.' : req.query.kapandi ? 'İki adımlı doğrulama kapatıldı.' : null, sekme: 'guvenlik' });
}));

portal.post('/hesabim/guvenlik', form, csrfDenetle, girisGerekli, asenkron(async (req, res) => {
  const k = kullaniciGetir(req.kullanici.id);
  const kod = String(req.body.kod ?? '').replace(/\s/g, '');
  const dogru = /^\d{6}$/.test(kod) && k.totp_sirri && authenticator.check(kod, k.totp_sirri);
  if (req.body.islem === 'ac' && dogru) {
    db.prepare('UPDATE kullanicilar SET totp_acik = 1 WHERE id = ?').run(k.id);
    kaydet('iki_adimli_acildi', 'bilgi', { kullanici: k.kullanici_adi, ip: req.ip });
    return res.redirect(302, '/hesabim/guvenlik?ok=1');
  }
  if (req.body.islem === 'kapat' && dogru) {
    db.prepare('UPDATE kullanicilar SET totp_acik = 0, totp_sirri = NULL WHERE id = ?').run(k.id);
    kaydet('iki_adimli_kapandi', 'bilgi', { kullanici: k.kullanici_adi, ip: req.ip });
    return res.redirect(302, '/hesabim/guvenlik?kapandi=1');
  }
  const uri = k.totp_sirri ? authenticator.keyuri(k.eposta, 'TekSifre - Selçuk Üniversitesi', k.totp_sirri) : null;
  const kurulum = !k.totp_acik && uri ? { sir: k.totp_sirri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 200 }) } : null;
  res.status(400).render('guvenlik', { k, kurulum, hata: 'Kod hatalı. Uygulamadaki güncel 6 haneli kodu girin.', bilgi: null, sekme: 'guvenlik' });
}));
