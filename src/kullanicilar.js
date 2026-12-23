// Kullanıcılar: kimlik çözme, parola doğrulama (üniversite API'si / demo), hesap kilitleme, roller ve claim'ler.

import crypto from 'node:crypto';
import { db, simdi } from './veritabani.js';
import { ayarlar } from './ayarlar.js';
import * as uni from './uniApi.js';
import { kaydet } from './denetim.js';

// ---------------------------------------------------------------- Demo kullanıcılar (yalnızca DEMO_MODU=acik)
// Kitin test aracı bu kullanıcılarla giriş yapar. Parola kodda değil, ortam değişkeninde; yoksa kitin belgelediği değer.
const DEMO_PAROLA_OZETI = crypto.scryptSync(process.env.DEMO_PAROLASI ?? 'Demo2026!Sifre', 'teksifre-demo', 32);

const YERLESIK_DEMO = [
  { kullaniciAdi: 'yonetici', ad: 'Sistem', soyad: 'Yöneticisi', tur: 'Sistem', roller: ['SistemYoneticisi'], bolum: null },
  { kullaniciAdi: '231101001', ad: 'Ali', soyad: 'Kaya', tur: 'Ogrenci', roller: ['Ogrenci'], bolum: 'Bilgisayar Mühendisliği', ogrenciNo: '231101001' },
  { kullaniciAdi: '231101002', ad: 'Zeynep', soyad: 'Arslan', tur: 'Ogrenci', roller: ['Ogrenci'], bolum: 'Bilgisayar Mühendisliği', ogrenciNo: '231101002' },
  { kullaniciAdi: 'akademik1', ad: 'Mehmet', soyad: 'Öztürk', unvan: 'Dr. Öğr. Üyesi', tur: 'AkademikPersonel', roller: ['AkademikPersonel'], bolum: 'Bilgisayar Mühendisliği', personelNo: 'A-1001' },
  { kullaniciAdi: 'idari1', ad: 'Ayşe', soyad: 'Demir', tur: 'IdariPersonel', roller: ['IdariPersonel'], bolum: 'Fakülte Sekreterliği', personelNo: 'I-2001' },
  { kullaniciAdi: 'baskan1', ad: 'Hasan', soyad: 'Yıldız', unvan: 'Prof. Dr.', tur: 'AkademikPersonel', roller: ['AkademikPersonel', 'BolumBaskani'], bolum: 'Bilgisayar Mühendisliği', personelNo: 'A-1002' },
];

const kullaniciEkleSql = db.prepare(`
INSERT INTO kullanicilar (sub, kullanici_adi, eposta, ad, soyad, unvan, tur, ogrenci_no, personel_no, bolum, kaynak, olusturma)
VALUES (@sub, @kullanici_adi, @eposta, @ad, @soyad, @unvan, @tur, @ogrenci_no, @personel_no, @bolum, @kaynak, @olusturma)
ON CONFLICT(kullanici_adi) DO NOTHING`);

export function demoKullaniciEkle(k) {
  const tur = k.tur ?? k.roller?.find((r) => ['Ogrenci', 'AkademikPersonel', 'IdariPersonel'].includes(r)) ?? 'IdariPersonel';
  kullaniciEkleSql.run({
    sub: crypto.randomUUID(),
    kullanici_adi: k.kullaniciAdi,
    eposta: (k.eposta ?? `${k.kullaniciAdi}@demo.teksifre.local`).toLowerCase(),
    ad: k.ad ?? '', soyad: k.soyad ?? '', unvan: k.unvan ?? null, tur,
    ogrenci_no: k.ogrenciNo ?? null, personel_no: k.personelNo ?? null, bolum: k.bolum ?? null,
    kaynak: 'demo', olusturma: simdi(),
  });
  const u = kullaniciAdiylaBul(k.kullaniciAdi);
  for (const r of k.roller ?? []) {
    if (r !== tur) rolVer(u.id, r, 'demo');
  }
}

export function demoKullanicilariHazirla() {
  if (ayarlar.demoModu) for (const k of YERLESIK_DEMO) demoKullaniciEkle(k);
  // Demo modu kapalıyken parolalı demo hesap sistemde kalmaz (oturumlarıyla birlikte silinir).
  else db.prepare("DELETE FROM kullanicilar WHERE kaynak = 'demo'").run();
}

// ---------------------------------------------------------------- Sorgular
export const kullaniciGetir = (id) => db.prepare('SELECT * FROM kullanicilar WHERE id = ?').get(id);
export const kullaniciAdiylaBul = (ad) => db.prepare('SELECT * FROM kullanicilar WHERE kullanici_adi = ?').get(ad);
export const epostaylaBul = (e) => db.prepare('SELECT * FROM kullanicilar WHERE eposta = ?').get(e);
export const subIleBul = (s) => db.prepare('SELECT * FROM kullanicilar WHERE sub = ?').get(s);

/** TekSifre rolleri: kullanıcı türü + verilen roller (BolumBaskani, uygulama yöneticisi, SistemYoneticisi) */
export function rolleriGetir(k) {
  const verilen = db.prepare('SELECT rol FROM kullanici_rolleri WHERE kullanici_id = ? ORDER BY rol').all(k.id).map((r) => r.rol);
  const tur = ['Ogrenci', 'AkademikPersonel', 'IdariPersonel'].includes(k.tur) ? [k.tur] : [];
  return [...new Set([...tur, ...verilen])];
}

export function rolVer(kullaniciId, rol, veren) {
  db.prepare('INSERT OR IGNORE INTO kullanici_rolleri (kullanici_id, rol, veren, tarih) VALUES (?, ?, ?, ?)').run(kullaniciId, rol, veren, simdi());
}
export function rolAl(kullaniciId, rol) {
  db.prepare('DELETE FROM kullanici_rolleri WHERE kullanici_id = ? AND rol = ?').run(kullaniciId, rol);
}

// ---------------------------------------------------------------- Giriş kimliği
/**
 * Giriş kutusuna yazılanı çözer (kurallar §6.2):
 * - 9 haneli öğrenci numarası → <no>@ogr.selcuk.edu.tr
 * - e-posta → olduğu gibi (küçük harf)
 * - demo modunda demo kullanıcı adı (akademik1 ...)
 */
export function girisKimligiCoz(girilen) {
  const g = String(girilen ?? '').trim().toLocaleLowerCase('tr').normalize('NFC');
  if (!g || g.length > 254) return null;
  if (ayarlar.demoModu) {
    const demo = db.prepare("SELECT * FROM kullanicilar WHERE kullanici_adi = ? AND kaynak = 'demo'").get(g);
    if (demo) return { tur: 'demo', anahtar: g, kullanici: demo };
  }
  if (/^\d{9}$/.test(g)) return { tur: 'uni', anahtar: `${g}@${ayarlar.ogrenciAlanAdi}` };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(g)) return { tur: 'uni', anahtar: g };
  return { tur: 'bilinmiyor', anahtar: g };
}

export function kurumAdresiMi(eposta) {
  const alan = eposta.split('@')[1] ?? '';
  return alan === ayarlar.kurumAlanAdi || alan.endsWith('.' + ayarlar.kurumAlanAdi);
}

// ---------------------------------------------------------------- Kilitleme
function kilitliMi(k) {
  return k?.kilit_bitis && k.kilit_bitis > simdi();
}
function hataliDenemeYaz(k, ip) {
  const n = k.hatali_deneme + 1;
  if (n >= ayarlar.kilitDenemeSayisi) {
    db.prepare('UPDATE kullanicilar SET hatali_deneme = 0, kilit_bitis = ? WHERE id = ?').run(simdi() + ayarlar.kilitDakika * 60000, k.id);
    kaydet('hesap_kilitlendi', 'bilgi', { kullanici: k.kullanici_adi, ip, ayrinti: `${n} hatalı deneme, ${ayarlar.kilitDakika} dk` });
  } else {
    db.prepare('UPDATE kullanicilar SET hatali_deneme = ? WHERE id = ?').run(n, k.id);
  }
}
// Kaydı olmayan hesaplar da kilitlenir; yoksa ilk kez giren birinin şifresi sınırsız denenebilirdi.
const denemeGetir = (eposta) => db.prepare('SELECT * FROM giris_denemeleri WHERE anahtar = ?').get(eposta);
function kayitsizDenemeYaz(eposta, ip) {
  const t = simdi();
  const sure = ayarlar.kilitDakika * 60000;
  db.prepare('DELETE FROM giris_denemeleri WHERE son_deneme < ?').run(t - sure);
  const n = (denemeGetir(eposta)?.sayi ?? 0) + 1;
  const kilit = n >= ayarlar.kilitDenemeSayisi;
  db.prepare(`INSERT INTO giris_denemeleri (anahtar, sayi, kilit_bitis, son_deneme) VALUES (?, ?, ?, ?)
    ON CONFLICT(anahtar) DO UPDATE SET sayi = excluded.sayi, kilit_bitis = excluded.kilit_bitis, son_deneme = excluded.son_deneme`)
    .run(eposta, kilit ? 0 : n, kilit ? t + sure : null, t);
  if (kilit) kaydet('hesap_kilitlendi', 'bilgi', { kullanici: eposta, ip, ayrinti: `${n} hatalı deneme, ${ayarlar.kilitDakika} dk (kayıtsız hesap)` });
}

export function kilidiAc(id) {
  db.prepare('UPDATE kullanicilar SET hatali_deneme = 0, kilit_bitis = NULL WHERE id = ?').run(id);
}

// ---------------------------------------------------------------- Profil (üniversite API'sinden)
async function uniProfiliGetir(eposta) {
  const ayar = await uni.bolumAyarlari();
  const bolumler = ayar?.bolumler ?? [];
  if (eposta.endsWith('@' + ayarlar.ogrenciAlanAdi)) {
    const no = eposta.split('@')[0];
    const o = /^\d{5,15}$/.test(no) ? await uni.ogrenciGetir(no) : null;
    return { tur: 'Ogrenci', ad: uni.buyukHarfDuzelt(o?.ad ?? ''), soyad: uni.buyukHarfDuzelt(o?.soyad ?? ''), ogrenci_no: no, bolum: o?.bolum ?? null, unvan: null, baskan: false };
  }
  if (!kurumAdresiMi(eposta)) return null; // kurum dışı adres TekSifre'ye giremez
  const baskanBolum = bolumler.find((b) => (b.bolum_baskani_eposta ?? '').toLowerCase() === eposta);
  if (baskanBolum) {
    const p = uni.unvanAdSoyadAyir(baskanBolum.bolum_baskani);
    return { tur: 'AkademikPersonel', ...p, bolum: baskanBolum.bolum, baskan: true };
  }
  const d = await uni.danismanGetir(eposta);
  if (d) {
    const p = uni.unvanAdSoyadAyir(d.unvan_ad_soyad);
    const bolum = d.ogrenciler?.[0]?.bolum ?? null;
    return { tur: 'AkademikPersonel', ...p, bolum, baskan: false };
  }
  // API'de danışman ya da başkan olarak görünmeyen personel: şimdilik idari personel sayılır, yönetici düzeltebilir.
  // Adı API'den gelmez; e-postadan tahmin edilir (ad.soyad@...), yönetici panelden görebilir.
  const p = eposta.split('@')[0].split(/[._]/).filter(Boolean).map(uni.buyukHarfDuzelt);
  return { tur: 'IdariPersonel', ad: p.slice(0, -1).join(' ') || p[0] || '', soyad: p.length > 1 ? p.at(-1) : '', unvan: null, bolum: null, baskan: false };
}

function uniKullanicisiniKaydet(eposta, p) {
  let k = epostaylaBul(eposta);
  if (!k) {
    kullaniciEkleSql.run({
      sub: crypto.randomUUID(), kullanici_adi: eposta, eposta, ad: p.ad, soyad: p.soyad, unvan: p.unvan, tur: p.tur,
      ogrenci_no: p.ogrenci_no ?? null, personel_no: null, bolum: p.bolum, kaynak: 'uni', olusturma: simdi(),
    });
    k = epostaylaBul(eposta);
  } else {
    // Önceden eklenmiş ya da eski kayıt: bilgileri güncelle (sub DEĞİŞMEZ). Yöneticinin düzelttiği tür korunur.
    db.prepare(`UPDATE kullanicilar SET ad = COALESCE(NULLIF(?, ''), ad), soyad = COALESCE(NULLIF(?, ''), soyad),
      unvan = COALESCE(?, unvan), bolum = COALESCE(?, bolum), ogrenci_no = COALESCE(?, ogrenci_no),
      tur = CASE WHEN kaynak = 'onceden' OR tur = 'IdariPersonel' THEN ? ELSE tur END, kaynak = 'uni' WHERE id = ?`)
      .run(p.ad, p.soyad, p.unvan, p.bolum, p.ogrenci_no ?? null, p.tur, k.id);
    k = kullaniciGetir(k.id);
  }
  // Bölüm başkanlığı tek kaynaktan (/ayarlar) her girişte eşitlenir (kurallar §2.2 madde 5)
  const baskanMi = db.prepare("SELECT 1 FROM kullanici_rolleri WHERE kullanici_id = ? AND rol = 'BolumBaskani'").get(k.id);
  if (p.baskan && !baskanMi) rolVer(k.id, 'BolumBaskani', 'uni-api /ayarlar');
  if (!p.baskan && baskanMi) rolAl(k.id, 'BolumBaskani');
  if (ayarlar.ilkYoneticiler.includes(eposta)) rolVer(k.id, 'SistemYoneticisi', 'ILK_YONETICI ayarı');
  return k;
}

// ---------------------------------------------------------------- Parola doğrulama
/**
 * @returns {Promise<{kullanici?:object, hata?:'gecersiz'|'kilitli'|'pasif'|'servis'|'kurum_disi'}>}
 */
export async function parolaDogrula(girilen, parola, ip) {
  const kimlik = girisKimligiCoz(girilen);
  if (!kimlik || !parola || parola.length > 256) return { hata: 'gecersiz' };

  if (kimlik.tur === 'demo') {
    const k = kimlik.kullanici;
    if (!k.aktif) return { hata: 'pasif' };
    if (kilitliMi(k)) return { hata: 'kilitli' };
    const oz = crypto.scryptSync(parola, 'teksifre-demo', 32);
    if (!crypto.timingSafeEqual(oz, DEMO_PAROLA_OZETI)) { hataliDenemeYaz(k, ip); return { hata: 'gecersiz' }; }
    return { kullanici: k };
  }
  if (kimlik.tur !== 'uni') return { hata: 'gecersiz' };

  const eposta = kimlik.anahtar;
  if (!kurumAdresiMi(eposta)) return { hata: 'kurum_disi' };
  const mevcut = epostaylaBul(eposta);
  if (mevcut && !mevcut.aktif) return { hata: 'pasif' };
  if (kilitliMi(mevcut ?? denemeGetir(eposta))) return { hata: 'kilitli' };

  let dogru;
  try {
    dogru = await uni.hesapDogrula(eposta, parola);
  } catch (e) {
    kaydet('giris', 'basarisiz', { kullanici: eposta, ip, ayrinti: e.message });
    return { hata: 'servis' };
  }
  if (!dogru) {
    if (mevcut) hataliDenemeYaz(mevcut, ip);
    else kayitsizDenemeYaz(eposta, ip);
    return { hata: 'gecersiz' };
  }
  let profil;
  try {
    profil = await uniProfiliGetir(eposta);
  } catch (e) {
    return { hata: 'servis' };
  }
  if (!profil) return { hata: 'kurum_disi' };
  db.prepare('DELETE FROM giris_denemeleri WHERE anahtar = ?').run(eposta);
  return { kullanici: uniKullanicisiniKaydet(eposta, profil) };
}

export function basariliGirisYaz(k) {
  db.prepare('UPDATE kullanicilar SET hatali_deneme = 0, kilit_bitis = NULL, son_giris = ? WHERE id = ?').run(simdi(), k.id);
}

// ---------------------------------------------------------------- Claim'ler (kapsama göre)
export function claimler(k, kapsamlar) {
  const c = { sub: k.sub };
  if (kapsamlar.includes('profile')) {
    Object.assign(c, {
      name: [k.ad, k.soyad].filter(Boolean).join(' ') || k.kullanici_adi,
      given_name: k.ad || undefined,
      family_name: k.soyad || undefined,
      preferred_username: k.kullanici_adi,
      title: k.unvan ?? undefined,
    });
  }
  if (kapsamlar.includes('email')) Object.assign(c, { email: k.eposta, email_verified: k.kaynak === 'uni' || k.kaynak === 'demo' });
  if (kapsamlar.includes('roles')) c.role = rolleriGetir(k);
  if (kapsamlar.includes('kurum')) {
    Object.assign(c, {
      user_type: k.tur,
      student_no: k.ogrenci_no ?? undefined,
      personnel_no: k.personel_no ?? undefined,
      department: k.bolum ?? undefined,
    });
  }
  return JSON.parse(JSON.stringify(c)); // undefined alanları at
}

// ---------------------------------------------------------------- Yönetim
export function kullaniciAra(q, limit = 100) {
  const s = `%${(q ?? '').trim()}%`;
  return db.prepare(`SELECT * FROM kullanicilar WHERE kullanici_adi LIKE ? OR eposta LIKE ? OR ad || ' ' || soyad LIKE ?
    OR IFNULL(ogrenci_no,'') LIKE ? ORDER BY son_giris DESC NULLS LAST, id LIMIT ?`).all(s, s, s, s, limit);
}

/** Henüz giriş yapmamış kişiyi e-postayla önceden ekler (parolasız). İlk girişte aynı kayıt kullanılır. */
export function oncedenEkle(eposta) {
  eposta = eposta.trim().toLowerCase();
  if (!kurumAdresiMi(eposta)) throw new Error('Yalnızca kurum adresi (selcuk.edu.tr) önceden eklenebilir.');
  const ogr = eposta.endsWith('@' + ayarlar.ogrenciAlanAdi);
  kullaniciEkleSql.run({
    sub: crypto.randomUUID(), kullanici_adi: eposta, eposta, ad: '', soyad: '', unvan: null,
    tur: ogr ? 'Ogrenci' : 'AkademikPersonel', ogrenci_no: ogr ? eposta.split('@')[0] : null, personel_no: null,
    bolum: null, kaynak: 'onceden', olusturma: simdi(),
  });
  return epostaylaBul(eposta);
}
