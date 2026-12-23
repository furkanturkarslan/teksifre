// Güvenlik ara katmanları: güvenlik başlıkları, CSRF koruması, IP başına istek sınırı.

import crypto from 'node:crypto';
import { ayarlar } from './ayarlar.js';

export function guvenlikBasliklari(_req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self' http: https:; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer', // yetkilendirme kodu Referer ile sızmasın
  });
  if (ayarlar.issuer.startsWith('https://')) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
}

/**
 * Asenkron işleyicide fırlayan hatayı Express'in hata katmanına taşır.
 * Express 4 bunu kendisi yapmaz; sarmalanmazsa tek bir bozuk istek bütün sunucuyu kapatır.
 */
export const asenkron = (isleyici) => (req, res, next) =>
  Promise.resolve().then(() => isleyici(req, res, next)).catch(next);

export function onbellekYok(_req, res, next) {
  res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
  next();
}

// ---- CSRF: "çift gönderim" yöntemi. Çerezdeki rastgele değer formdaki gizli alanla aynı olmalı.
const CSRF_CEREZ = 'teksifre_csrf';
export function csrfHazirla(req, res, next) {
  let t = req.cookies?.[CSRF_CEREZ];
  if (!t || !/^[\w-]{20,}$/.test(t)) {
    t = crypto.randomBytes(24).toString('base64url');
    res.cookie(CSRF_CEREZ, t, { httpOnly: true, sameSite: 'lax', secure: ayarlar.issuer.startsWith('https://'), path: '/' });
  }
  res.locals.csrf = t;
  next();
}
export function csrfDenetle(req, res, next) {
  const c = req.cookies?.[CSRF_CEREZ];
  const f = req.body?._csrf;
  if (typeof c === 'string' && typeof f === 'string' && c.length === f.length &&
      crypto.timingSafeEqual(Buffer.from(c), Buffer.from(f))) return next();
  res.status(400).render('hata', { baslik: 'Form süresi doldu', mesaj: 'Sayfayı yenileyip yeniden deneyin.', kod: 'csrf' });
}

// ---- IP başına dakikalık sınır (giriş, iki adımlı doğrulama). Aşılırsa 429.
const sayac = new Map();
export function istekSiniri(limit = ayarlar.ipDakikadaIstek) {
  return (req, res, next) => {
    const dakika = Math.floor(Date.now() / 60000);
    const anahtar = `${req.ip}|${req.path}|${dakika}`;
    const n = (sayac.get(anahtar) ?? 0) + 1;
    sayac.set(anahtar, n);
    if (sayac.size > 10000) for (const k of sayac.keys()) if (!k.endsWith(`|${dakika}`)) sayac.delete(k);
    if (n > limit) {
      res.set('Retry-After', '60');
      return res.status(429).render('hata', { baslik: 'Çok fazla deneme', mesaj: 'Bir dakika bekleyip yeniden deneyin.', kod: '429' });
    }
    next();
  };
}

/** returnUrl yalnızca kendi sitemizde bir yol olabilir (açık yönlendirme açığını önler). */
export function guvenliDonus(url, varsayilan = '/hesabim') {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || url.startsWith('/\\')) return varsayilan;
  return url;
}
