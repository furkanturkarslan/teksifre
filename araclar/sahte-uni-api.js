// Sahte üniversite API'si (yalnızca çevrimdışı geliştirme ve ekran görüntüsü için).
// Uçlar ve alan adları üniversitenin test API'siyle (2.1.0) aynıdır; veriler tamamen kurgusaldır.
// Gerçek API'ye erişiminiz varsa .env içinde UNI_API_ADRESI değerini değiştirin.
// Çalıştırma: npm run sahte-api   (port 4010)  →  .env: UNI_API_ADRESI=http://localhost:4010

import http from 'node:http';

const PORT = Number(process.env.SAHTE_API_PORT ?? 4010);
const PAROLA = process.env.SAHTE_API_PAROLASI ?? 'Deneme2026!';
const BM = { birimkod: '1101', bolum: 'Bilgisayar Mühendisliği', fakulte: 'Teknoloji Fakültesi' };
const EE = { birimkod: '1102', bolum: 'Elektrik-Elektronik Mühendisliği', fakulte: 'Teknoloji Fakültesi' };

const danismanlar = [
  { unvan_ad_soyad: 'Dr. Öğr. Üyesi Elif ÇELİK', eposta: 'elif.celik@selcuk.edu.tr', ...BM },
  { unvan_ad_soyad: 'Doç. Dr. Murat AKSOY', eposta: 'murat.aksoy@selcuk.edu.tr', ...BM },
  { unvan_ad_soyad: 'Öğr. Gör. Selin KARA', eposta: 'selin.kara@selcuk.edu.tr', ...EE },
];
const ogrenciler = [
  ['233301901', 'Deniz', 'Yılmaz', 'K', BM, 3, 3.12, 'elif.celik@selcuk.edu.tr'],
  ['233301902', 'Emre', 'Şahin', 'E', BM, 3, 2.87, 'elif.celik@selcuk.edu.tr'],
  ['233301903', 'Buse', 'Koç', 'K', BM, 4, 3.45, 'murat.aksoy@selcuk.edu.tr'],
  ['233301904', 'Kerem', 'Aydın', 'E', EE, 2, 2.64, 'selin.kara@selcuk.edu.tr'],
].map(([no, ad, soyad, cinsiyet, b, sinif, gano, de]) => ({
  ogrenci_no: no, ad, soyad, cinsiyet, fakulte: b.fakulte, birimkod: b.birimkod, bolum: b.bolum,
  ogretim_turu: 'Normal Öğretim', okul_turu: 'Lisans', sinif, gano, akts: sinif * 60 - 30, ogrenim_durumu: 'Aktif',
  uyruk: 'T.C.', danisman: danismanlar.find((d) => d.eposta === de).unvan_ad_soyad, danisman_eposta: de,
}));
const ayarlar = {
  son_guncelleme: '2026-12-08T09:00:00',
  bolumler: [
    { ...BM, bolum_baskani: 'Prof. Dr. Kemal ERDEM', bolum_baskani_eposta: 'kemal.erdem@selcuk.edu.tr', son_guncelleme: '2026-12-08T09:00:00' },
    { ...EE, bolum_baskani: 'Prof. Dr. Nur ÖZKAN', bolum_baskani_eposta: 'nur.ozkan@selcuk.edu.tr', son_guncelleme: '2026-12-08T09:00:00' },
  ],
};
// Doğrulanabilir hesaplar: bütün öğrenciler, danışmanlar, başkanlar ve bir idari personel
const hesaplar = new Set([
  ...ogrenciler.map((o) => `${o.ogrenci_no}@ogr.selcuk.edu.tr`),
  ...danismanlar.map((d) => d.eposta),
  ...ayarlar.bolumler.map((b) => b.bolum_baskani_eposta),
  'fatma.dogan@selcuk.edu.tr',
]);

const json = (res, durum, veri) => {
  res.writeHead(durum, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(veri));
};

http.createServer((req, res) => {
  const yol = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let m;
  if (req.method === 'GET' && yol === '/health') {
    return json(res, 200, { durum: 'saglikli', surum: '2.1.0', veri_yuklenme_zamani: ayarlar.son_guncelleme,
      kayit_sayilari: { ogrenci: ogrenciler.length, danisman: danismanlar.length }, api_anahtari_gerekli: false, veri_hatasi: null });
  }
  if (req.method === 'GET' && yol === '/ayarlar') return json(res, 200, ayarlar);
  if (req.method === 'GET' && (m = yol.match(/^\/ogrenci\/(\d{5,15})$/))) {
    const o = ogrenciler.find((x) => x.ogrenci_no === m[1]);
    return o ? json(res, 200, o) : json(res, 404, { detail: 'Öğrenci bulunamadı' });
  }
  if (req.method === 'GET' && (m = yol.match(/^\/danisman\/(.{3,254})$/))) {
    const d = danismanlar.find((x) => x.eposta === m[1].toLowerCase());
    if (!d) return json(res, 404, { detail: 'Danışman bulunamadı' });
    const list = ogrenciler.filter((o) => o.danisman_eposta === d.eposta);
    return json(res, 200, { unvan_ad_soyad: d.unvan_ad_soyad, eposta: d.eposta, ogrenci_sayisi: list.length, ogrenciler: list });
  }
  if (req.method === 'GET' && (m = yol.match(/^\/birim\/(\d{1,10})\/danismanlar$/))) {
    const b = [BM, EE].find((x) => x.birimkod === m[1]);
    if (!b) return json(res, 404, { detail: 'Birim bulunamadı' });
    const ds = danismanlar.filter((d) => d.birimkod === b.birimkod).map((d) => ({
      unvan_ad_soyad: d.unvan_ad_soyad, eposta: d.eposta, ogrenci_sayisi: ogrenciler.filter((o) => o.danisman_eposta === d.eposta).length }));
    return json(res, 200, { birimkod: b.birimkod, bolum: b.bolum, fakulte: b.fakulte, danisman_sayisi: ds.length, danismanlar: ds });
  }
  if (req.method === 'POST' && yol === '/hesap/dogrula') {
    let govde = '';
    req.on('data', (p) => { govde += p; if (govde.length > 4096) req.destroy(); });
    req.on('end', () => {
      let g;
      try { g = JSON.parse(govde); } catch { return json(res, 422, { detail: [{ msg: 'JSON bekleniyor' }] }); }
      if (typeof g.eposta !== 'string' || typeof g.sifre !== 'string') return json(res, 422, { detail: [{ msg: 'eposta ve sifre zorunlu' }] });
      const eposta = g.eposta.toLowerCase();
      json(res, 200, { eposta, dogrulandi: hesaplar.has(eposta) && g.sifre === PAROLA });
    });
    return;
  }
  json(res, 404, { detail: 'Not Found' });
}).listen(PORT, () => console.log(`Sahte üniversite API: http://localhost:${PORT} (kurgusal veri)`));
