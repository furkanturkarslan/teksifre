// Denetim kaydı: kim, ne zaman, nereden, ne yaptı. Parola, token, istemci sırrı ASLA yazılmaz.

import { db, simdi } from './veritabani.js';

const ekle = db.prepare(
  'INSERT INTO denetim (zaman, olay, sonuc, kullanici, ip, client_id, ayrinti) VALUES (?, ?, ?, ?, ?, ?, ?)'
);

/**
 * @param {string} olay   ör. giris, cikis, token, yetkisiz_erisim, hesap_kilitlendi, rol_verildi
 * @param {'basarili'|'basarisiz'|'bilgi'} sonuc
 */
export function kaydet(olay, sonuc, { kullanici = null, ip = null, clientId = null, ayrinti = null } = {}) {
  ekle.run(simdi(), olay, sonuc, kullanici, ip, clientId, ayrinti ? String(ayrinti).slice(0, 500) : null);
}

export function sonKayitlar({ limit = 200, olay = null, kullanici = null } = {}) {
  let sql = 'SELECT * FROM denetim WHERE 1=1';
  const p = [];
  if (olay) { sql += ' AND olay = ?'; p.push(olay); }
  if (kullanici) { sql += ' AND kullanici LIKE ?'; p.push(`%${kullanici}%`); }
  sql += ' ORDER BY zaman DESC LIMIT ?';
  p.push(limit);
  return db.prepare(sql).all(...p);
}

/** Son 7 günün başarılı / başarısız giriş sayıları (Türkiye saatiyle, eskiden yeniye). */
export function haftalikGirisler() {
  const gunAdi = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }); // 2026-12-23
  const gunler = Array.from({ length: 7 }, (_, i) => simdi() - (6 - i) * 24 * 3600 * 1000);
  const tablo = new Map(gunler.map((ms) => [gunAdi(ms), {
    etiket: new Date(ms).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul', day: 'numeric', month: 'short' }), basarili: 0, basarisiz: 0 }]));
  for (const k of db.prepare("SELECT zaman, sonuc FROM denetim WHERE olay = 'giris' AND zaman > ?").all(gunler[0] - 24 * 3600 * 1000)) {
    const g = tablo.get(gunAdi(k.zaman));
    if (g && k.sonuc in g) g[k.sonuc] += 1;
  }
  return [...tablo.values()];
}

/** Denetim kaydını CSV'ye çevirir. =, +, -, @ ile başlayan değerler Excel'de formül olarak çalışmasın diye etkisizleştirilir. */
export function csvYap(kayitlar) {
  const alan = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replaceAll('"', '""')}"`;
  };
  const satirlar = kayitlar.map((d) => [new Date(d.zaman).toISOString(), d.olay, d.sonuc, d.kullanici, d.client_id, d.ip, d.ayrinti].map(alan).join(';'));
  return '\uFEFF' + ['Zaman;Olay;Sonuç;Kullanıcı;Otomasyon;IP;Ayrıntı', ...satirlar].join('\r\n');
}

export function istatistik() {
  const gun = simdi() - 24 * 3600 * 1000;
  const say = (olay, sonuc) =>
    db.prepare('SELECT COUNT(*) n FROM denetim WHERE olay = ? AND sonuc = ? AND zaman > ?').get(olay, sonuc, gun).n;
  return {
    basariliGiris: say('giris', 'basarili'),
    basarisizGiris: say('giris', 'basarisiz'),
    kilitlenen: say('hesap_kilitlendi', 'bilgi'),
    yetkisiz: say('yetkisiz_erisim', 'basarisiz'),
  };
}
