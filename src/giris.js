// Giriş (/giris), iki adımlı doğrulama (/giris/dogrulama) ve portal çıkışı (/cikis).

import crypto from 'node:crypto';
import express from 'express';
import { authenticator } from 'otplib';
import { db } from './veritabani.js';
import { parolaDogrula, basariliGirisYaz, kullaniciGetir } from './kullanicilar.js';
import { oturumAc, oturumKapat, cerezSil } from './oturum.js';
import { asenkron, csrfDenetle, istekSiniri, guvenliDonus, onbellekYok } from './guvenlik.js';
import { ayarlar } from './ayarlar.js';
import { kaydet } from './denetim.js';

export const giris = express.Router();
const form = express.urlencoded({ extended: false });
authenticator.options = { window: 1 }; // ±30 sn saat kaymasına izin

const HATA_MESAJI = {
  gecersiz: 'E-posta / öğrenci numarası ya da parola hatalı.',
  kilitli: 'Çok sayıda hatalı deneme nedeniyle hesabınız geçici olarak kilitlendi. 15 dakika sonra yeniden deneyin.',
  pasif: 'Hesabınız TekSifre\'de pasif durumda. Bilgi İşlem ile iletişime geçin.',
  servis: 'Üniversite kimlik servisine şu an ulaşılamıyor. Biraz sonra yeniden deneyin.',
  kurum_disi: 'TekSifre yalnızca kurum hesaplarıyla (selcuk.edu.tr) kullanılır.',
};

// İki adımlı doğrulamada bekleyen girişler (parola doğru, kod bekleniyor). 5 dk geçerli.
const bekleyenler = new Map();

/** 6 haneli kodu doğrular. Aynı kod ikinci kez kabul edilmez (omuz üstünden görülen kod işe yaramaz). */
function totpKullan(k, kod) {
  const fark = /^\d{6}$/.test(kod) ? authenticator.checkDelta(kod, k.totp_sirri) : null;
  if (fark === null) return false;
  const adim = Math.floor(Date.now() / 30000) + fark;
  if (k.totp_son_adim !== null && adim <= k.totp_son_adim) return false;
  db.prepare('UPDATE kullanicilar SET totp_son_adim = ? WHERE id = ?').run(adim, k.id);
  return true;
}

function girisSayfasi(res, { durum = 200, hata = null, girilen = '', returnUrl = '/hesabim', bilgi = null } = {}) {
  res.status(durum).render('giris', { hata, girilen, returnUrl, bilgi });
}

giris.get('/giris', onbellekYok, (req, res) => {
  const returnUrl = guvenliDonus(req.query.returnUrl);
  // Oturum zaten açıksa (başka bir otomasyondan girilmiş) parola sormadan devam: tek oturum açmanın özü.
  if (req.oturum && !req.query.yeniden) return res.redirect(302, returnUrl);
  const bilgi = req.query.cikis ? 'Oturumunuz kapatıldı. Bağlı bütün otomasyonlardan çıkış yapıldı.' : null;
  girisSayfasi(res, { returnUrl, bilgi });
});

giris.post('/giris', onbellekYok, istekSiniri(), form, csrfDenetle, asenkron(async (req, res) => {
  const girilen = String(req.body.UserName ?? '').trim();
  const parola = String(req.body.Password ?? '');
  const returnUrl = guvenliDonus(req.body.returnUrl);

  const sonuc = await parolaDogrula(girilen, parola, req.ip);
  if (sonuc.hata) {
    kaydet('giris', 'basarisiz', { kullanici: girilen.slice(0, 120), ip: req.ip, ayrinti: sonuc.hata });
    const durum = sonuc.hata === 'servis' ? 503 : sonuc.hata === 'kilitli' ? 423 : 401;
    return girisSayfasi(res, { durum, hata: HATA_MESAJI[sonuc.hata], girilen, returnUrl });
  }
  const k = sonuc.kullanici;
  if (k.totp_acik) {
    const anahtar = crypto.randomBytes(24).toString('base64url');
    bekleyenler.set(anahtar, { kullaniciId: k.id, returnUrl, bitis: Date.now() + 5 * 60000, deneme: 0 });
    res.cookie('teksifre_2fa', anahtar, { httpOnly: true, sameSite: 'lax', secure: ayarlar.issuer.startsWith('https://'), path: '/giris', maxAge: 5 * 60000 });
    kaydet('giris_parola', 'basarili', { kullanici: k.kullanici_adi, ip: req.ip, ayrinti: 'iki adımlı kod bekleniyor' });
    return res.redirect(302, '/giris/dogrulama');
  }
  basariliGirisYaz(k);
  oturumAc(res, req, k);
  kaydet('giris', 'basarili', { kullanici: k.kullanici_adi, ip: req.ip, ayrinti: 'parola' });
  res.redirect(302, returnUrl);
}));

giris.get('/giris/dogrulama', onbellekYok, (req, res) => {
  const b = bekleyenler.get(req.cookies?.teksifre_2fa);
  if (!b || b.bitis < Date.now()) return res.redirect(302, '/giris');
  res.render('dogrulama', { hata: null, kullanici: kullaniciGetir(b.kullaniciId) });
});

giris.post('/giris/dogrulama', onbellekYok, istekSiniri(), form, csrfDenetle, (req, res) => {
  const anahtar = req.cookies?.teksifre_2fa;
  const b = bekleyenler.get(anahtar);
  if (!b || b.bitis < Date.now()) return res.redirect(302, '/giris');
  const k = kullaniciGetir(b.kullaniciId);
  const kod = String(req.body.kod ?? '').replace(/\s/g, '');
  if (!totpKullan(k, kod)) {
    b.deneme += 1;
    kaydet('giris_2fa', 'basarisiz', { kullanici: k.kullanici_adi, ip: req.ip });
    if (b.deneme >= 5) { bekleyenler.delete(anahtar); return res.redirect(302, '/giris'); }
    return res.status(401).render('dogrulama', { hata: 'Kod hatalı ya da süresi geçmiş.', kullanici: k });
  }
  bekleyenler.delete(anahtar);
  res.clearCookie('teksifre_2fa', { path: '/giris' });
  basariliGirisYaz(k);
  oturumAc(res, req, k, { ikiAdimli: true });
  kaydet('giris', 'basarili', { kullanici: k.kullanici_adi, ip: req.ip, ayrinti: 'parola + iki adımlı kod' });
  res.redirect(302, b.returnUrl);
});

// Portal çıkışı: TekSifre oturumu kapanır, bağlı otomasyonlara back-channel bildirimi gider.
giris.post('/cikis', onbellekYok, form, csrfDenetle, asenkron(async (req, res) => {
  if (req.oturum) await oturumKapat(req.oturum.sid, 'TekSifre portalından çıkış', req.ip);
  cerezSil(res);
  res.redirect(302, '/giris?cikis=1');
}));
