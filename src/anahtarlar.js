// İmza anahtarı (RS256). ID token, logout_token ve rol sorgusu belirteçleri bu anahtarla imzalanır.
// Açık anahtar /.well-known/jwks adresinde yayımlanır; otomasyonlar imzayı oradan doğrular.
// Özel anahtar data/ klasöründe durur ve depoya girmez (.gitignore).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateKeyPair, exportJWK, importJWK, SignJWT } from 'jose';
import { ayarlar } from './ayarlar.js';

let ozelAnahtar;
let acikJwk;

export async function anahtarlariHazirla() {
  let jwk;
  if (fs.existsSync(ayarlar.anahtarDosyasi)) {
    jwk = JSON.parse(fs.readFileSync(ayarlar.anahtarDosyasi, 'utf8'));
  } else {
    const { privateKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
    jwk = await exportJWK(privateKey);
    jwk.kid = crypto.randomBytes(8).toString('hex');
    jwk.alg = 'RS256';
    jwk.use = 'sig';
    fs.mkdirSync(path.dirname(ayarlar.anahtarDosyasi), { recursive: true });
    fs.writeFileSync(ayarlar.anahtarDosyasi, JSON.stringify(jwk), { mode: 0o600 });
  }
  ozelAnahtar = await importJWK(jwk, 'RS256');
  const { kty, n, e, kid, alg, use } = jwk;
  acikJwk = { kty, n, e, kid, alg, use };
}

export const jwks = () => ({ keys: [acikJwk] });

/** JWT imzalar. typ: 'JWT' (ID token), 'logout+jwt', 'role-query+jwt' */
export async function imzala(govde, { typ = 'JWT', sure = ayarlar.tokenSaniye } = {}) {
  const t = Math.floor(Date.now() / 1000);
  return new SignJWT(govde)
    .setProtectedHeader({ alg: 'RS256', kid: acikJwk.kid, typ })
    .setIssuer(ayarlar.issuer)
    .setIssuedAt(t)
    .setExpirationTime(t + sure)
    .sign(ozelAnahtar);
}

export const acikAnahtar = () => importJWK(acikJwk, 'RS256');
