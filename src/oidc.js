// OpenID Connect uçları: keşif, JWKS, authorize, token, userinfo, endsession.
// Akış: Authorization Code + PKCE (S256 zorunlu). İmza: RS256.

import crypto from 'node:crypto';
import express from 'express';
import { compactVerify, decodeJwt } from 'jose';
import { ayarlar } from './ayarlar.js';
import { jwks, imzala, acikAnahtar } from './anahtarlar.js';
import { istemciBul, sirDogruMu, erisimVarMi, DESTEKLENEN_KAPSAMLAR } from './istemciler.js';
import { rolleriGetir, claimler, kullaniciGetir } from './kullanicilar.js';
import { istemciyiOturumaEkle, oturumAcikMi, oturumKapat, oturumGetir, cerezSil } from './oturum.js';
import { asenkron, csrfDenetle, onbellekYok } from './guvenlik.js';
import { kaydet } from './denetim.js';

export const oidc = express.Router();
const rastgele = (n = 32) => crypto.randomBytes(n).toString('base64url');
const b64sha256 = (s) => crypto.createHash('sha256').update(s).digest('base64url');

// Kısa ömürlü kayıtlar bellekte (tek sunucu). Birden çok sunucu olursa Redis'e taşınır.
const kodlar = new Map(); // yetkilendirme kodu → {...}
const erisimTokenlari = new Map(); // access token özeti → {...}
setInterval(() => {
  const t = Date.now();
  for (const [k, v] of kodlar) if (v.bitis < t) kodlar.delete(k);
  for (const [k, v] of erisimTokenlari) if (v.bitis < t) erisimTokenlari.delete(k);
}, 60000).unref();

// ------------------------------------------------------------------ Keşif ve anahtarlar
oidc.get('/.well-known/openid-configuration', (_req, res) => {
  const i = ayarlar.issuer;
  res.json({
    issuer: i,
    authorization_endpoint: `${i}/connect/authorize`,
    token_endpoint: `${i}/connect/token`,
    userinfo_endpoint: `${i}/connect/userinfo`,
    end_session_endpoint: `${i}/connect/endsession`,
    jwks_uri: `${i}/.well-known/jwks`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    scopes_supported: DESTEKLENEN_KAPSAMLAR,
    claims_supported: ['sub', 'sid', 'name', 'given_name', 'family_name', 'preferred_username', 'title', 'email',
      'email_verified', 'role', 'user_type', 'student_no', 'personnel_no', 'department', 'auth_time', 'amr'],
    backchannel_logout_supported: true,
    backchannel_logout_session_supported: true,
    frontchannel_logout_supported: false,
    authorization_response_iss_parameter_supported: true,
    prompt_values_supported: ['none', 'login'],
  });
});

oidc.get('/.well-known/jwks', (_req, res) => res.json(jwks()));

// ------------------------------------------------------------------ authorize
oidc.get('/connect/authorize', onbellekYok, (req, res) => {
  const q = req.query;
  const istemci = istemciBul(q.client_id);
  // İlk iki hata otomasyona geri GÖNDERİLMEZ (dönüş adresine güvenilemez); sayfada gösterilir.
  if (!istemci || !istemci.aktif) {
    kaydet('yetkilendirme', 'basarisiz', { ip: req.ip, clientId: String(q.client_id ?? ''), ayrinti: 'client_id gecersiz' });
    return res.status(400).render('hata', { baslik: 'Tanınmayan uygulama', mesaj: 'Bu uygulama TekSifre\'ye kayıtlı değil ya da pasif.', kod: 'client_id gecersiz' });
  }
  if (!istemci.girisDonusAdresleri.includes(q.redirect_uri)) {
    kaydet('yetkilendirme', 'basarisiz', { ip: req.ip, clientId: istemci.clientId, ayrinti: 'redirect_uri kayitli degil' });
    return res.status(400).render('hata', { baslik: 'Yönlendirme adresi geçersiz', mesaj: 'Uygulamanın gönderdiği dönüş adresi kayıttakiyle aynı değil.', kod: 'redirect_uri kayitli degil' });
  }
  const geriHata = (error, aciklama) => {
    const u = new URL(q.redirect_uri);
    u.searchParams.set('error', error);
    if (aciklama) u.searchParams.set('error_description', aciklama);
    if (q.state) u.searchParams.set('state', q.state);
    u.searchParams.set('iss', ayarlar.issuer);
    return res.redirect(302, u.href);
  };
  if (q.response_type !== 'code') return geriHata('unsupported_response_type', 'Yalnızca code desteklenir');
  const kapsamlar = String(q.scope ?? '').split(/\s+/).filter(Boolean);
  if (!kapsamlar.includes('openid')) return geriHata('invalid_scope', 'openid kapsamı zorunlu');
  if (kapsamlar.some((k) => !istemci.kapsamlar.includes(k))) return geriHata('invalid_scope', 'İstemciye izinli olmayan kapsam');
  if (!q.code_challenge || q.code_challenge_method !== 'S256' || !/^[\w-]{43,128}$/.test(q.code_challenge)) {
    return geriHata('invalid_request', 'PKCE (S256) zorunlu');
  }
  const istem = String(q.prompt ?? '').split(' ');

  // Oturum yoksa (ya da yeniden giriş istendiyse) giriş sayfasına
  if (!req.oturum || istem.includes('login')) {
    if (istem.includes('none')) return geriHata('login_required');
    const p = new URLSearchParams(q);
    p.delete('prompt'); // döngüyü önle
    const donus = `/connect/authorize?${p}`;
    return res.redirect(302, `/giris?returnUrl=${encodeURIComponent(donus)}${istem.includes('login') ? '&yeniden=1' : ''}`);
  }
  if (q.max_age !== undefined && Date.now() - req.oturum.baslangic > Number(q.max_age) * 1000) {
    if (istem.includes('none')) return geriHata('login_required');
    const p = new URLSearchParams(q);
    p.delete('max_age');
    return res.redirect(302, `/giris?yeniden=1&returnUrl=${encodeURIComponent(`/connect/authorize?${p}`)}`);
  }

  // Rol kısıtı: izinli rollerden hiçbiri yoksa 403 (uygulamaya hiç dönülmez)
  const k = req.kullanici;
  const roller = rolleriGetir(k);
  if (!erisimVarMi(istemci, roller)) {
    kaydet('yetkisiz_erisim', 'basarisiz', { kullanici: k.kullanici_adi, ip: req.ip, clientId: istemci.clientId, ayrinti: `roller: ${roller.join(',') || '-'}` });
    return res.status(403).render('erisim-yok', { istemci, kullanici: k, roller });
  }

  const kod = rastgele();
  kodlar.set(kod, {
    clientId: istemci.clientId, redirectUri: q.redirect_uri, challenge: q.code_challenge, nonce: q.nonce,
    kapsamlar, sid: req.oturum.sid, kullaniciId: k.id, authTime: Math.floor(req.oturum.baslangic / 1000),
    ikiAdimli: !!req.oturum.iki_adimli, bitis: Date.now() + ayarlar.kodSaniye * 1000,
  });
  istemciyiOturumaEkle(req.oturum.sid, istemci.clientId);
  kaydet('yetkilendirme', 'basarili', { kullanici: k.kullanici_adi, ip: req.ip, clientId: istemci.clientId });

  const u = new URL(q.redirect_uri);
  u.searchParams.set('code', kod);
  if (q.state) u.searchParams.set('state', q.state);
  u.searchParams.set('iss', ayarlar.issuer);
  res.redirect(302, u.href);
});

// ------------------------------------------------------------------ token
function istemciKimligi(req) {
  const b = req.get('authorization');
  if (b?.startsWith('Basic ')) {
    const metin = Buffer.from(b.slice(6), 'base64').toString();
    const ayrac = metin.indexOf(':');
    if (ayrac < 0) return {};
    try {
      return { id: decodeURIComponent(metin.slice(0, ayrac)), sir: decodeURIComponent(metin.slice(ayrac + 1)), yontem: 'basic' };
    } catch {
      return {}; // bozuk yüzde kodlaması: istemci tanınmadı (401)
    }
  }
  return { id: req.body.client_id, sir: req.body.client_secret, yontem: req.body.client_secret ? 'post' : 'none' };
}

oidc.post('/connect/token', onbellekYok, express.urlencoded({ extended: false }), asenkron(async (req, res) => {
  const hata = (durum, error, aciklama) => res.status(durum).json({ error, error_description: aciklama });
  const ki = istemciKimligi(req);
  const istemci = istemciBul(ki.id);
  if (!istemci || !istemci.aktif) return hata(401, 'invalid_client', 'İstemci tanınmadı');
  if (istemci.tur === 'gizli' && !sirDogruMu(istemci, ki.sir)) {
    kaydet('token', 'basarisiz', { ip: req.ip, clientId: istemci.clientId, ayrinti: 'istemci sırrı yanlış' });
    return hata(401, 'invalid_client', 'İstemci kimliği doğrulanamadı');
  }
  if (req.body.grant_type !== 'authorization_code') return hata(400, 'unsupported_grant_type', 'Yalnızca authorization_code');

  const kod = String(req.body.code ?? '');
  const kayit = kodlar.get(kod);
  if (kayit?.kullanildi) {
    // Kod ikinci kez geldi: çalınmış olabilir. İlk kullanımda verilen token da iptal edilir (RFC 6749 §4.1.2).
    kodlar.delete(kod);
    if (kayit.erisimOzeti) erisimTokenlari.delete(kayit.erisimOzeti);
    kaydet('token', 'basarisiz', { ip: req.ip, clientId: istemci.clientId, ayrinti: 'kod ikinci kez kullanıldı' });
    return hata(400, 'invalid_grant', 'Kod daha önce kullanılmış');
  }
  if (kayit) kayit.kullanildi = true; // tek kullanımlık
  if (!kayit || kayit.bitis < Date.now()) return hata(400, 'invalid_grant', 'Kod geçersiz ya da süresi dolmuş');
  if (kayit.clientId !== istemci.clientId) return hata(400, 'invalid_grant', 'Kod bu istemciye ait değil');
  if (kayit.redirectUri !== req.body.redirect_uri) return hata(400, 'invalid_grant', 'redirect_uri eşleşmiyor');
  const dogrulayici = String(req.body.code_verifier ?? '');
  if (!/^[\w.~-]{43,128}$/.test(dogrulayici) || b64sha256(dogrulayici) !== kayit.challenge) {
    return hata(400, 'invalid_grant', 'PKCE doğrulaması başarısız');
  }
  if (!oturumAcikMi(kayit.sid)) return hata(400, 'invalid_grant', 'Oturum kapanmış');

  const k = kullaniciGetir(kayit.kullaniciId);
  const c = claimler(k, kayit.kapsamlar);
  const idToken = await imzala({
    ...c, aud: istemci.clientId, nonce: kayit.nonce, sid: kayit.sid, auth_time: kayit.authTime,
    amr: kayit.ikiAdimli ? ['pwd', 'otp', 'mfa'] : ['pwd'],
  });
  const erisim = rastgele();
  kayit.erisimOzeti = b64sha256(erisim);
  erisimTokenlari.set(kayit.erisimOzeti, {
    kullaniciId: k.id, clientId: istemci.clientId, kapsamlar: kayit.kapsamlar, sid: kayit.sid,
    bitis: Date.now() + ayarlar.tokenSaniye * 1000,
  });
  kaydet('token', 'basarili', { kullanici: k.kullanici_adi, ip: req.ip, clientId: istemci.clientId });
  res.json({ access_token: erisim, token_type: 'Bearer', expires_in: ayarlar.tokenSaniye, id_token: idToken, scope: kayit.kapsamlar.join(' ') });
}));

// ------------------------------------------------------------------ userinfo
oidc.all('/connect/userinfo', onbellekYok, express.urlencoded({ extended: false }), (req, res) => {
  const b = req.get('authorization') ?? '';
  const token = b.startsWith('Bearer ') ? b.slice(7) : req.body?.access_token;
  const kayit = token ? erisimTokenlari.get(b64sha256(token)) : null;
  if (!kayit || kayit.bitis < Date.now() || !oturumAcikMi(kayit.sid)) {
    res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
    return res.status(401).json({ error: 'invalid_token' });
  }
  res.json(claimler(kullaniciGetir(kayit.kullaniciId), kayit.kapsamlar));
});

// ------------------------------------------------------------------ endsession (uygulamadan çıkış)
async function idTokenIpucuCoz(ipucu) {
  if (typeof ipucu !== 'string' || ipucu.length > 8192) return null;
  try {
    await compactVerify(ipucu, await acikAnahtar()); // imza doğru mu? (süresi dolmuş olabilir; bu normal)
    const p = decodeJwt(ipucu);
    if (p.iss !== ayarlar.issuer || 'events' in p) return null;
    return p;
  } catch {
    return null;
  }
}

async function cikisIsle(req, res) {
  const g = { ...req.query, ...(req.method === 'POST' ? req.body : {}) };
  const ipucu = await idTokenIpucuCoz(g.id_token_hint);
  const istemci = istemciBul(ipucu?.aud ?? g.client_id);
  const donus = istemci && g.post_logout_redirect_uri && istemci.cikisDonusAdresleri.includes(g.post_logout_redirect_uri)
    ? g.post_logout_redirect_uri : null;
  const onaylandi = req.method === 'POST' && g.karar === 'cikis';

  // id_token_hint yoksa kullanıcıdan onay al (başka bir sitenin kullanıcıyı habersizce çıkarmasını önler)
  if (req.oturum && !ipucu && !onaylandi) {
    return res.render('cikis-onay', { istemci, params: g });
  }
  if (req.oturum) {
    await oturumKapat(req.oturum.sid, istemci ? `${istemci.clientId} üzerinden çıkış` : 'çıkış', req.ip);
  } else if (ipucu?.sid && oturumGetir(ipucu.sid)?.bitis == null && oturumAcikMi(ipucu.sid)) {
    await oturumKapat(ipucu.sid, `${istemci?.clientId ?? ''} üzerinden çıkış`, req.ip);
  }
  cerezSil(res);
  if (donus) {
    const u = new URL(donus);
    if (g.state) u.searchParams.set('state', g.state);
    return res.redirect(302, u.href);
  }
  res.render('cikis-tamam', { istemci });
}

oidc.get('/connect/endsession', onbellekYok, asenkron(cikisIsle));
oidc.post('/connect/endsession', onbellekYok, express.urlencoded({ extended: false }), csrfDenetle, asenkron(cikisIsle));
