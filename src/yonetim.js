// Yönetim paneli (/yonetim): yalnızca SistemYoneticisi rolü.
// Genel bakış, otomasyonlar (istemciler), kullanıcılar ve roller, aktif oturumlar, denetim kaydı.

import express from 'express';
import { db } from './veritabani.js';
import { ayarlar } from './ayarlar.js';
import { kullaniciAra, kullaniciGetir, rolleriGetir, rolVer, rolAl, kilidiAc, oncedenEkle } from './kullanicilar.js';
import { tumIstemciler, istemciBul, aktiflikDegistir } from './istemciler.js';
import { aktifOturumlar, oturumKapat } from './oturum.js';
import { sonKayitlar, istatistik, haftalikGirisler, csvYap, kaydet } from './denetim.js';
import { asenkron, csrfDenetle, onbellekYok } from './guvenlik.js';
import { girisGerekli } from './portal.js';
import * as uni from './uniApi.js';

export const yonetim = express.Router();
const form = express.urlencoded({ extended: false });

function yoneticiGerekli(req, res, next) {
  if (!rolleriGetir(req.kullanici).includes('SistemYoneticisi')) {
    kaydet('yonetim_erisim', 'basarisiz', { kullanici: req.kullanici.kullanici_adi, ip: req.ip });
    return res.status(403).render('hata', { baslik: 'Yetkiniz yok', mesaj: 'Yönetim paneli yalnızca TekSifre yöneticilerine açıktır.', kod: '403' });
  }
  next();
}
yonetim.use('/yonetim', onbellekYok, girisGerekli, yoneticiGerekli);

const rolListesi = () => db.prepare(`SELECT r.*, (SELECT COUNT(*) FROM kullanici_rolleri kr WHERE kr.rol = r.kod) AS kisi
  FROM roller r ORDER BY CASE r.tur WHEN 'kullanici_turu' THEN 0 WHEN 'kurum_gorevi' THEN 1 WHEN 'uygulama_yoneticisi' THEN 2 ELSE 3 END, r.kod`).all();

yonetim.get('/yonetim', asenkron(async (req, res) => {
  let servis;
  try {
    const s = await uni.saglik();
    servis = { durum: s?.durum ?? 'bilinmiyor', surum: s?.surum, adres: ayarlar.uniApiAdresi };
  } catch (e) {
    servis = { durum: 'ulasilamiyor', hata: e.message, adres: ayarlar.uniApiAdresi };
  }
  const sayilar = {
    kullanici: db.prepare('SELECT COUNT(*) n FROM kullanicilar').get().n,
    istemci: db.prepare('SELECT COUNT(*) n FROM istemciler WHERE aktif = 1').get().n,
    oturum: aktifOturumlar().length,
    kilitli: db.prepare('SELECT COUNT(*) n FROM kullanicilar WHERE kilit_bitis > ?').get(Date.now()).n,
    ikiAdimli: db.prepare('SELECT COUNT(*) n FROM kullanicilar WHERE totp_acik = 1').get().n,
  };
  res.render('yonetim/genel', { k: req.kullanici, sekme: 'genel', servis, sayilar, ist: istatistik(), hafta: haftalikGirisler(), son: sonKayitlar({ limit: 8 }), demo: ayarlar.demoModu });
}));

yonetim.get('/yonetim/istemciler', (req, res) => {
  const istemciler = tumIstemciler().map((i) => ({
    ...i,
    oturum: db.prepare(`SELECT COUNT(*) n FROM oturum_istemcileri oi JOIN oturumlar o ON o.sid = oi.sid WHERE oi.client_id = ? AND o.bitis IS NULL`).get(i.clientId).n,
  }));
  res.render('yonetim/istemciler', { k: req.kullanici, sekme: 'istemciler', istemciler });
});

yonetim.post('/yonetim/istemciler/:id/durum', form, csrfDenetle, (req, res) => {
  const i = istemciBul(req.params.id);
  if (i) {
    aktiflikDegistir(i.clientId, !i.aktif);
    kaydet('istemci_durumu', 'bilgi', { kullanici: req.kullanici.kullanici_adi, ip: req.ip, clientId: i.clientId, ayrinti: i.aktif ? 'pasif yapıldı' : 'aktif yapıldı' });
  }
  res.redirect(302, '/yonetim/istemciler');
});

yonetim.get('/yonetim/kullanicilar', (req, res) => {
  const liste = kullaniciAra(String(req.query.q ?? '')).map((u) => ({ ...u, roller: rolleriGetir(u) }));
  res.render('yonetim/kullanicilar', { k: req.kullanici, sekme: 'kullanicilar', liste, q: req.query.q ?? '', hata: req.query.hata ?? null });
});

yonetim.post('/yonetim/kullanicilar/onceden', form, csrfDenetle, (req, res) => {
  try {
    const u = oncedenEkle(String(req.body.eposta ?? ''));
    kaydet('onceden_eklendi', 'bilgi', { kullanici: req.kullanici.kullanici_adi, ip: req.ip, ayrinti: u.eposta });
    res.redirect(302, `/yonetim/kullanicilar/${u.id}`);
  } catch (e) {
    res.redirect(302, `/yonetim/kullanicilar?hata=${encodeURIComponent(e.message)}`);
  }
});

yonetim.get('/yonetim/kullanicilar/:id', (req, res) => {
  const u = kullaniciGetir(Number(req.params.id));
  if (!u) return res.redirect(302, '/yonetim/kullanicilar');
  const verilen = db.prepare('SELECT kr.*, r.ad, r.tur FROM kullanici_rolleri kr JOIN roller r ON r.kod = kr.rol WHERE kullanici_id = ? ORDER BY kr.tarih').all(u.id);
  const atanabilir = rolListesi().filter((r) => r.tur !== 'kullanici_turu' && !verilen.some((v) => v.rol === r.kod)
    && !(r.kod === 'BolumBaskani' && u.kaynak === 'uni')); // bölüm başkanlığı üniversite API'sinden gelir
  res.render('yonetim/kullanici', {
    k: req.kullanici, sekme: 'kullanicilar', u, roller: rolleriGetir(u), verilen, atanabilir,
    oturumlar: aktifOturumlar(u.id), kayitlar: sonKayitlar({ kullanici: u.kullanici_adi, limit: 15 }),
  });
});

yonetim.post('/yonetim/kullanicilar/:id/islem', form, csrfDenetle, asenkron(async (req, res) => {
  const u = kullaniciGetir(Number(req.params.id));
  if (!u) return res.redirect(302, '/yonetim/kullanicilar');
  const yapan = req.kullanici.kullanici_adi;
  const { islem, rol, tur } = req.body;
  if (islem === 'rol_ver' && rol) {
    if (rol === 'BolumBaskani' && u.kaynak === 'uni') {
      // Bölüm başkanlığı üniversite API'sinden (/ayarlar) gelir; elle verilmez (kurallar §2.2-5)
    } else {
      rolVer(u.id, rol, yapan);
      kaydet('rol_verildi', 'bilgi', { kullanici: yapan, ip: req.ip, ayrinti: `${u.kullanici_adi} ← ${rol}` });
    }
  } else if (islem === 'rol_al' && rol) {
    rolAl(u.id, rol);
    kaydet('rol_alindi', 'bilgi', { kullanici: yapan, ip: req.ip, ayrinti: `${u.kullanici_adi} ✕ ${rol}` });
  } else if (islem === 'kilit_ac') {
    kilidiAc(u.id);
    kaydet('kilit_acildi', 'bilgi', { kullanici: yapan, ip: req.ip, ayrinti: u.kullanici_adi });
  } else if (islem === 'tur' && ['Ogrenci', 'AkademikPersonel', 'IdariPersonel'].includes(tur)) {
    db.prepare('UPDATE kullanicilar SET tur = ? WHERE id = ?').run(tur, u.id);
    kaydet('tur_degisti', 'bilgi', { kullanici: yapan, ip: req.ip, ayrinti: `${u.kullanici_adi} → ${tur}` });
  } else if (islem === 'aktiflik') {
    db.prepare('UPDATE kullanicilar SET aktif = ? WHERE id = ?').run(u.aktif ? 0 : 1, u.id);
    if (u.aktif) for (const o of aktifOturumlar(u.id)) await oturumKapat(o.sid, 'hesap pasif yapıldı', req.ip);
    kaydet('hesap_durumu', 'bilgi', { kullanici: yapan, ip: req.ip, ayrinti: `${u.kullanici_adi} ${u.aktif ? 'pasif' : 'aktif'}` });
  } else if (islem === 'oturumlari_kapat') {
    for (const o of aktifOturumlar(u.id)) await oturumKapat(o.sid, 'yönetici kapattı', req.ip);
  } else if (islem === 'iki_adimli_sifirla') {
    db.prepare('UPDATE kullanicilar SET totp_acik = 0, totp_sirri = NULL WHERE id = ?').run(u.id);
    kaydet('iki_adimli_sifirlandi', 'bilgi', { kullanici: yapan, ip: req.ip, ayrinti: u.kullanici_adi });
  }
  res.redirect(302, `/yonetim/kullanicilar/${u.id}`);
}));

yonetim.get('/yonetim/roller', (req, res) => {
  res.render('yonetim/roller', { k: req.kullanici, sekme: 'roller', roller: rolListesi() });
});

yonetim.get('/yonetim/oturumlar', (req, res) => {
  res.render('yonetim/oturumlar', { k: req.kullanici, sekme: 'yoturumlar', oturumlar: aktifOturumlar() });
});

yonetim.post('/yonetim/oturumlar/kapat', form, csrfDenetle, asenkron(async (req, res) => {
  await oturumKapat(String(req.body.sid ?? ''), 'yönetici kapattı', req.ip);
  res.redirect(302, '/yonetim/oturumlar');
}));

yonetim.get('/yonetim/denetim.csv', (req, res) => {
  const kayitlar = sonKayitlar({ olay: String(req.query.olay ?? '') || null, kullanici: String(req.query.q ?? '') || null, limit: 10000 });
  kaydet('denetim_indirildi', 'bilgi', { kullanici: req.kullanici.kullanici_adi, ip: req.ip, ayrinti: `${kayitlar.length} kayıt` });
  res.attachment('teksifre-denetim.csv').type('text/csv; charset=utf-8').send(csvYap(kayitlar));
});

yonetim.get('/yonetim/denetim', (req, res) => {
  const olaylar = db.prepare('SELECT DISTINCT olay FROM denetim ORDER BY olay').all().map((r) => r.olay);
  res.render('yonetim/denetim', {
    k: req.kullanici, sekme: 'denetim', olaylar, secili: String(req.query.olay ?? ''), q: String(req.query.q ?? ''),
    kayitlar: sonKayitlar({ olay: String(req.query.olay ?? '') || null, kullanici: String(req.query.q ?? '') || null, limit: 300 }),
  });
});
