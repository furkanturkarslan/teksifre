import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { authenticator } from 'otplib';
import { ortamiBaslat, Tarayici, pkce, yetkiAdresi, tokenIste, ADRES, ISTEMCI, UNI_PAROLA } from './yardimci.js';

let kapat;
before(async () => { kapat = await ortamiBaslat(); });
after(async () => { await kapat?.(); });

/** Giriş yapmış tarayıcıyla yetkilendirme kodu alır. */
async function kodAl(t) {
  const { dogrulayici, meydan } = pkce();
  const y = await t.iste(yetkiAdresi(meydan));
  assert.equal(y.status, 302);
  const donus = new URL(y.headers.get('location'));
  assert.equal(donus.searchParams.get('state'), 'durum-1');
  return { kod: donus.searchParams.get('code'), dogrulayici };
}

describe('Giriş', () => {
  test('doğru şifreyle portal açılır', async () => {
    const t = new Tarayici();
    assert.equal((await t.girisYap('akademik1')).headers.get('location'), '/hesabim');
    assert.match(await (await t.iste('/hesabim')).text(), /Mehmet Öztürk/);
  });
  test('öğrenci numarası kurum e-postasına çözülür', async () => {
    const t = new Tarayici();
    assert.equal((await t.girisYap('233301903', UNI_PAROLA)).status, 302);
    assert.match(await (await t.iste('/hesabim')).text(), /233301903@ogr\.selcuk\.edu\.tr/);
  });
  test('kurum dışı adres reddedilir', async () => {
    const y = await new Tarayici().girisYap('biri@example.com');
    assert.equal(y.status, 401);
    assert.match(await y.text(), /yalnızca kurum hesaplarıyla/);
  });
  test('CSRF belirteci olmayan form reddedilir', async () => {
    const t = new Tarayici();
    await t.iste('/giris');
    assert.equal((await t.iste('/giris', { form: { _csrf: 'yanlis', UserName: 'akademik1', Password: 'x' } })).status, 400);
  });
  test('girişten sonra başka siteye yönlendirilemez', async () => {
    for (const kotu of ['https://kotu.example', '//kotu.example', '/\\kotu.example']) {
      assert.equal((await new Tarayici().girisYap('akademik1', undefined, kotu)).headers.get('location'), '/hesabim');
    }
  });
  test('5 hatalı denemede hesap kilitlenir (kaydı olmayan hesap dahil)', async () => {
    for (const hesap of ['idari1', '233301904']) {
      const t = new Tarayici();
      for (let i = 0; i < 5; i++) assert.equal((await t.girisYap(hesap, 'yanlis')).status, 401);
      assert.equal((await t.girisYap(hesap, 'yanlis')).status, 423);
      // Kilitliyken doğru şifre de kabul edilmez
      assert.equal((await t.girisYap(hesap, hesap === 'idari1' ? undefined : UNI_PAROLA)).status, 423);
    }
  });
});

describe('OpenID Connect', () => {
  test('kod akışı imzası doğrulanabilen ID token verir', async () => {
    const t = new Tarayici();
    await t.girisYap('akademik1');
    const { kod, dogrulayici } = await kodAl(t);
    const y = await (await tokenIste(kod, dogrulayici)).json();
    const { payload } = await jwtVerify(y.id_token, createRemoteJWKSet(new URL(`${ADRES}/.well-known/jwks`)), { issuer: ADRES, audience: ISTEMCI.id });
    assert.equal(payload.nonce, 'nonce-1');
    assert.deepEqual(payload.role, ['AkademikPersonel']);
    const bilgi = await fetch(`${ADRES}/connect/userinfo`, { headers: { authorization: `Bearer ${y.access_token}` } });
    assert.equal((await bilgi.json()).sub, payload.sub);
  });
  test('kod ikinci kez kullanılırsa ilk token da iptal edilir', async () => {
    const t = new Tarayici();
    await t.girisYap('akademik1');
    const { kod, dogrulayici } = await kodAl(t);
    const { access_token } = await (await tokenIste(kod, dogrulayici)).json();
    assert.equal((await tokenIste(kod, dogrulayici)).status, 400);
    assert.equal((await fetch(`${ADRES}/connect/userinfo`, { headers: { authorization: `Bearer ${access_token}` } })).status, 401);
  });
  test('yanlış PKCE doğrulayıcısı ve yanlış istemci sırrı reddedilir', async () => {
    const t = new Tarayici();
    await t.girisYap('akademik1');
    const a = await kodAl(t);
    assert.equal((await tokenIste(a.kod, pkce().dogrulayici)).status, 400);
    const b = await kodAl(t);
    assert.equal((await tokenIste(b.kod, b.dogrulayici, { sir: 'yanlis' })).status, 401);
  });
  test('kayıtlı olmayan dönüş adresine yönlendirme yapılmaz', async () => {
    const y = await new Tarayici().iste(yetkiAdresi(pkce().meydan, { redirect_uri: 'https://kotu.example/geri' }));
    assert.equal(y.status, 400);
    assert.equal(y.headers.get('location'), null);
  });
  test('rolü uymayan kullanıcı 403 alır', async () => {
    const t = new Tarayici();
    await t.girisYap('231101001');
    assert.equal((await t.iste(yetkiAdresi(pkce().meydan))).status, 403);
  });
  test('çıkıştan sonra token geçersizdir', async () => {
    const t = new Tarayici();
    await t.girisYap('akademik1');
    const { kod, dogrulayici } = await kodAl(t);
    const { access_token } = await (await tokenIste(kod, dogrulayici)).json();
    await t.iste('/cikis', { form: {} });
    assert.equal((await fetch(`${ADRES}/connect/userinfo`, { headers: { authorization: `Bearer ${access_token}` } })).status, 401);
  });
  test('bozuk istek sunucuyu kapatmaz', async () => {
    for (const metin of ['%', '%:%', 'ayracsiz']) {
      const y = await fetch(`${ADRES}/connect/token`, {
        method: 'POST', headers: { authorization: `Basic ${Buffer.from(metin).toString('base64')}` }, body: new URLSearchParams({ a: 'b' }),
      });
      assert.equal(y.status, 401);
    }
    assert.equal((await fetch(`${ADRES}/saglik`)).status, 200);
  });
});

describe('İki adımlı doğrulama', () => {
  test('açılınca kod istenir ve aynı kod ikinci kez kabul edilmez', async () => {
    const t = new Tarayici();
    await t.girisYap('231101002');
    const sir = (await (await t.iste('/hesabim/guvenlik')).text()).match(/class="anahtar">([^<]+)</)[1].replace(/\s/g, '');
    assert.equal((await t.iste('/hesabim/guvenlik', { form: { islem: 'ac', kod: authenticator.generate(sir) } })).headers.get('location'), '/hesabim/guvenlik?ok=1');

    const kod = authenticator.generate(sir);
    const b = new Tarayici();
    assert.equal((await b.girisYap('231101002')).headers.get('location'), '/giris/dogrulama');
    assert.equal((await b.iste('/hesabim')).headers.get('location').startsWith('/giris'), true); // kod girilmeden portal açılmaz
    assert.equal((await b.iste('/giris/dogrulama', { form: { kod } })).headers.get('location'), '/hesabim');

    const c = new Tarayici();
    await c.girisYap('231101002');
    assert.equal((await c.iste('/giris/dogrulama', { form: { kod } })).status, 401);
  });
});

describe('Yönetim paneli', () => {
  test('yalnızca yöneticiye açıktır', async () => {
    const t = new Tarayici();
    await t.girisYap('231101001');
    assert.equal((await t.iste('/yonetim')).status, 403);
    assert.equal((await t.iste('/yonetim/denetim.csv')).status, 403);
  });
  test('denetim kaydı CSV iner; formül gibi başlayan değer etkisizleşir', async () => {
    await new Tarayici().girisYap('=1+1', 'yanlis');
    const t = new Tarayici();
    await t.girisYap('yonetici');
    assert.match(await (await t.iste('/yonetim')).text(), /Son 7 gün/);
    const y = await t.iste('/yonetim/denetim.csv');
    assert.match(y.headers.get('content-disposition'), /teksifre-denetim\.csv/);
    const metin = await y.text();
    assert.match(metin, /"'=1\+1"/);
    assert.doesNotMatch(metin, /Demo2026/);
  });
});
