// SQLite veritabanı: kullanıcılar, roller, istemciler (otomasyonlar), oturumlar, denetim kaydı.
// Parola HİÇBİR tabloda tutulmaz: parolayı üniversite API'si doğrular.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite'; // Node.js'in kendi SQLite modülü: ek kurulum / derleme gerekmez
import { ayarlar } from './ayarlar.js';

fs.mkdirSync(path.dirname(ayarlar.veritabani), { recursive: true });
export const db = new DatabaseSync(ayarlar.veritabani);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS kullanicilar (
  id            INTEGER PRIMARY KEY,
  sub           TEXT NOT NULL UNIQUE,          -- değişmez kimlik; otomasyonlar bununla eşler
  kullanici_adi TEXT NOT NULL UNIQUE,          -- e-posta ya da demo kullanıcı adı
  eposta        TEXT NOT NULL UNIQUE,
  ad            TEXT NOT NULL DEFAULT '',
  soyad         TEXT NOT NULL DEFAULT '',
  unvan         TEXT,
  tur           TEXT NOT NULL,                 -- Ogrenci / AkademikPersonel / IdariPersonel / Sistem
  ogrenci_no    TEXT,
  personel_no   TEXT,
  bolum         TEXT,
  kaynak        TEXT NOT NULL,                 -- uni (üniversite API) / demo / onceden (giriş yapmadan eklendi)
  aktif         INTEGER NOT NULL DEFAULT 1,
  hatali_deneme INTEGER NOT NULL DEFAULT 0,
  kilit_bitis   INTEGER,                       -- epoch ms
  totp_sirri    TEXT,
  totp_acik     INTEGER NOT NULL DEFAULT 0,
  olusturma     INTEGER NOT NULL,
  son_giris     INTEGER
);

CREATE TABLE IF NOT EXISTS roller (
  kod      TEXT PRIMARY KEY,
  ad       TEXT NOT NULL,
  aciklama TEXT NOT NULL DEFAULT '',
  tur      TEXT NOT NULL                      -- kullanici_turu / kurum_gorevi / uygulama_yoneticisi / sistem
);

CREATE TABLE IF NOT EXISTS kullanici_rolleri (
  kullanici_id INTEGER NOT NULL REFERENCES kullanicilar(id) ON DELETE CASCADE,
  rol          TEXT NOT NULL REFERENCES roller(kod),
  veren        TEXT,
  tarih        INTEGER NOT NULL,
  PRIMARY KEY (kullanici_id, rol)
);

CREATE TABLE IF NOT EXISTS istemciler (
  client_id        TEXT PRIMARY KEY,
  ad               TEXT NOT NULL,
  aciklama         TEXT NOT NULL DEFAULT '',
  ikon             TEXT,
  tur              TEXT NOT NULL DEFAULT 'gizli',
  sir_ozeti        TEXT,                       -- istemci sırrının SHA-256 özeti (sırrın kendisi tutulmaz)
  ana_sayfa        TEXT,
  giris_donus      TEXT NOT NULL,              -- JSON dizi
  cikis_donus      TEXT NOT NULL,              -- JSON dizi
  backchannel      TEXT,
  rol_sorgu        TEXT,
  kapsamlar        TEXT NOT NULL,
  izinli_roller    TEXT NOT NULL,              -- JSON dizi
  aktif            INTEGER NOT NULL DEFAULT 1,
  kaynak_dosya     TEXT,
  guncelleme       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oturumlar (
  sid          TEXT PRIMARY KEY,               -- ID token'daki "sid" (otomasyonlar görür)
  cerez_ozeti  TEXT NOT NULL UNIQUE,           -- tarayıcı çerezinin SHA-256 özeti (çerezin kendisi tutulmaz)
  kullanici_id INTEGER NOT NULL REFERENCES kullanicilar(id) ON DELETE CASCADE,
  baslangic    INTEGER NOT NULL,
  son_islem    INTEGER NOT NULL,
  bitis        INTEGER,                         -- kapandıysa zamanı
  ip           TEXT,
  tarayici     TEXT,
  iki_adimli   INTEGER NOT NULL DEFAULT 0
);

-- Bu oturumla hangi otomasyonlara girildi? Çıkışta hepsine back-channel bildirimi gider.
CREATE TABLE IF NOT EXISTS oturum_istemcileri (
  sid       TEXT NOT NULL REFERENCES oturumlar(sid) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  ilk_giris INTEGER NOT NULL,
  PRIMARY KEY (sid, client_id)
);

-- TekSifre'de henüz kaydı olmayan hesaplara yapılan hatalı denemeler (kayıtlı hesaplarda kullanicilar tablosu kullanılır).
CREATE TABLE IF NOT EXISTS giris_denemeleri (
  anahtar     TEXT PRIMARY KEY,                -- e-posta
  sayi        INTEGER NOT NULL DEFAULT 0,
  kilit_bitis INTEGER,
  son_deneme  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS denetim (
  id        INTEGER PRIMARY KEY,
  zaman     INTEGER NOT NULL,
  olay      TEXT NOT NULL,
  sonuc     TEXT NOT NULL,                     -- basarili / basarisiz / bilgi
  kullanici TEXT,
  ip        TEXT,
  client_id TEXT,
  ayrinti   TEXT
);
CREATE INDEX IF NOT EXISTS denetim_zaman ON denetim(zaman DESC);
`);

// Eski veritabanlarına sonradan eklenen sütunlar
if (!db.prepare('PRAGMA table_info(kullanicilar)').all().some((s) => s.name === 'totp_son_adim')) {
  db.exec('ALTER TABLE kullanicilar ADD COLUMN totp_son_adim INTEGER');
}

// Yerleşik ve önerilen roller (kurallar.md §2.1)
const rolEkle = db.prepare('INSERT OR IGNORE INTO roller (kod, ad, aciklama, tur) VALUES (?, ?, ?, ?)');
for (const [kod, ad, tur, aciklama] of [
  ['Ogrenci', 'Öğrenci', 'kullanici_turu', 'Yerleşik kullanıcı türü'],
  ['AkademikPersonel', 'Akademik Personel', 'kullanici_turu', 'Yerleşik kullanıcı türü'],
  ['IdariPersonel', 'İdari Personel', 'kullanici_turu', 'Yerleşik kullanıcı türü'],
  ['SistemYoneticisi', 'TekSifre Yöneticisi', 'sistem', 'TekSifre yönetim paneli. Otomasyonlarda yetki vermez.'],
  ['BolumBaskani', 'Bölüm Başkanı', 'kurum_gorevi', 'Bölüm başkanları; bölüm "department" bilgisinden okunur'],
  ['SdsYoneticisi', 'SDS Yöneticisi', 'uygulama_yoneticisi', 'Selçuk SDS'],
  ['IskurYoneticisi', 'İŞKUR Yöneticisi', 'uygulama_yoneticisi', 'İŞKUR'],
  ['EtikKurulYoneticisi', 'Etik Kurul Yöneticisi', 'uygulama_yoneticisi', 'Etik Kurul'],
  ['CapYdpKoordinatoru', 'ÇAP/YDP Koordinatörü', 'uygulama_yoneticisi', 'Çift Anadal / Yandal'],
  ['DanismanlikYoneticisi', 'Danışmanlık Yöneticisi', 'uygulama_yoneticisi', 'Öğrenci Danışmanlık'],
  ['StajYoneticisi', 'Staj Yöneticisi', 'uygulama_yoneticisi', 'Staj Otomasyonu'],
  ['IntibakYoneticisi', 'İntibak Yöneticisi', 'uygulama_yoneticisi', 'İntibak Otomasyonu'],
  ['MezuniyetYoneticisi', 'Mezuniyet Yöneticisi', 'uygulama_yoneticisi', 'Mezuniyet Otomasyonu'],
  ['KurulKarariYoneticisi', 'Kurul Kararı Yöneticisi', 'uygulama_yoneticisi', 'Bölüm Kurul Kararı'],
  ['MudekYoneticisi', 'MÜDEK Yöneticisi', 'uygulama_yoneticisi', 'MÜDEK Otomasyonu'],
  ['LisansProjeYoneticisi', 'Lisans Projeleri Yöneticisi', 'uygulama_yoneticisi', 'Lisans Projeleri'],
]) rolEkle.run(kod, ad, aciklama, tur);

export const simdi = () => Date.now();
