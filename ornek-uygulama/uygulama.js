// Örnek otomasyon: TekSifre'ye kitin resmî Node paketiyle (@teksifre/client) bağlanır.
// Amaç: TekSifre'nin kit sözleşmesine uyduğunu başka bir uygulamanın gözünden göstermek (test aracının 9 denetimi).
// Çalıştırma: npm install && npm run baslat   (port 5101)

import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createTekSifreClient, sealValue, unsealValue, LogoutTokenError } from '@teksifre/client';

const PORT = 5101;
const ADRES = `http://localhost:${PORT}`;
const OTURUM_SIRRI = process.env.SESSION_SECRET ?? crypto.randomBytes(32).toString('hex');

const teksifre = createTekSifreClient({
  issuer: process.env.TEKSIFRE_ISSUER ?? 'http://localhost:5000',
  clientId: 'teksifre-ornek',
  clientSecret: process.env.TEKSIFRE_CLIENT_SECRET ?? 'yerel-gelistirme-sirri-teksifre-ornek-7f3a',
  redirectUri: `${ADRES}/api/auth/callback`,
  postLogoutRedirectUri: `${ADRES}/`,
  roleMap: { OGRENCI: ['Ogrenci'], PERSONEL: ['AkademikPersonel', 'IdariPersonel'], BASKAN: ['BolumBaskani'] },
});

// Uygulamanın kendi oturumu: sunucuda (bellekte) durur, tarayıcıya yalnızca HttpOnly çerez gider.
const oturumlar = new Map();
const app = express();
app.use(cookieParser());

function oturumGetir(req) {
  const o = oturumlar.get(req.cookies.ornek_oturum);
  return o ?? null;
}
async function aktifOturum(req) {
  const o = oturumGetir(req);
  if (!o) return null;
  if (!(await teksifre.isSessionActive({ sid: o.user.sid, sub: o.user.sub, loginAt: o.loginAt }))) {
    oturumlar.delete(req.cookies.ornek_oturum);
    return null;
  }
  return o;
}

app.get('/api/auth/login', async (req, res) => {
  const { url, pending } = await teksifre.beginLogin({ returnTo: String(req.query.returnTo ?? '/') });
  res.cookie('ornek_giris', await sealValue(pending, OTURUM_SIRRI), { httpOnly: true, sameSite: 'lax', maxAge: 600000 });
  res.redirect(url);
});

app.get('/api/auth/callback', async (req, res) => {
  try {
    const pending = await unsealValue(req.cookies.ornek_giris, OTURUM_SIRRI);
    res.clearCookie('ornek_giris');
    const login = await teksifre.completeLogin(`${ADRES}${req.originalUrl}`, pending);
    const anahtar = crypto.randomBytes(32).toString('base64url');
    oturumlar.set(anahtar, { user: login.user, idToken: login.idToken, loginAt: login.loginAt });
    res.cookie('ornek_oturum', anahtar, { httpOnly: true, sameSite: 'lax' });
    res.redirect(login.returnTo);
  } catch (e) {
    console.error('[ornek] giriş dönüşü:', e.message);
    res.status(400).send('Giriş tamamlanamadı');
  }
});

app.get('/api/auth/me', async (req, res) => {
  const o = await aktifOturum(req);
  if (!o) return res.status(401).json({ hata: 'oturum yok' });
  const u = o.user;
  res.json({ sub: u.sub, sid: u.sid, preferred_username: u.raw?.preferred_username, name: u.name, email: u.email,
    title: u.title, department: u.department, roles: u.roles, appRoles: u.appRoles });
});

app.post('/api/auth/logout', async (req, res) => {
  const o = oturumGetir(req);
  oturumlar.delete(req.cookies.ornek_oturum);
  res.clearCookie('ornek_oturum');
  res.redirect(o ? await teksifre.buildLogoutUrl({ idToken: o.idToken }) : '/');
});

// TekSifre sunucusu çağırır (tarayıcı değil): tek çıkış
app.post('/api/auth/backchannel-logout', express.urlencoded({ extended: false }), async (req, res) => {
  try {
    const { sid, sub } = await teksifre.handleBackChannelLogout(req.body.logout_token);
    for (const [k, o] of oturumlar) if ((sid && o.user.sid === sid) || (!sid && o.user.sub === sub)) oturumlar.delete(k);
    res.sendStatus(200);
  } catch (e) {
    res.status(e instanceof LogoutTokenError ? 400 : 500).send(e.message);
  }
});

// TekSifre ana ekranının rol sorgusu (kartta "bu uygulamadaki rolünüz")
app.post('/api/auth/roles', express.urlencoded({ extended: false }), async (req, res) => {
  try {
    await teksifre.verifyRoleQueryToken(req.body.role_query_token);
    res.json({ erisim: true, roller: ['Deneme kullanıcısı'] });
  } catch {
    res.status(400).json({ error: 'invalid_request' });
  }
});

app.get('/', async (req, res) => {
  const o = await aktifOturum(req);
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Örnek Otomasyon</title>
  <body style="font-family:system-ui;max-width:640px;margin:3rem auto">
  <h1>Örnek Otomasyon</h1>
  ${o ? `<p>Hoş geldiniz <b>${o.user.displayName ?? o.user.name}</b> (${o.user.roles.join(', ')})</p>
  <form method="post" action="/api/auth/logout"><button>Çıkış</button></form>`
    : `<p>Oturum yok.</p><a href="/api/auth/login">TekSifre ile giriş</a>`}</body>`);
});

app.listen(PORT, () => console.log(`Örnek otomasyon: ${ADRES}`));
