// TekSifre sunucusu: giriş noktası. Çalıştırma: npm run baslat
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { ayarlar } from './ayarlar.js';
import './veritabani.js';
import { anahtarlariHazirla } from './anahtarlar.js';
import { demoKullanicilariHazirla, rolleriGetir } from './kullanicilar.js';
import { istemcileriYukle } from './istemciler.js';
import { oturumOku } from './oturum.js';
import { guvenlikBasliklari, csrfHazirla } from './guvenlik.js';
import { oidc } from './oidc.js';
import { giris } from './giris.js';
import { portal } from './portal.js';
import { yonetim } from './yonetim.js';

await anahtarlariHazirla();
demoKullanicilariHazirla();
const yuklenen = istemcileriYukle();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback'); // canlıda ters vekil (nginx/IIS) arkasında gerçek IP için
app.set('view engine', 'ejs');
app.set('views', path.join(ayarlar.kok, 'views'));

app.use(guvenlikBasliklari);
app.use('/statik', express.static(path.join(ayarlar.kok, 'public'), { maxAge: '1h' }));
app.use(cookieParser());
app.use(oturumOku);
app.use(csrfHazirla);
app.use((req, res, next) => {
  res.locals.oturumKullanici = req.kullanici;
  res.locals.yonetici = req.kullanici ? rolleriGetir(req.kullanici).includes('SistemYoneticisi') : false;
  res.locals.demoModu = ayarlar.demoModu;
  res.locals.tarih = (ms) => (ms ? new Date(ms).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'short', timeStyle: 'short' }) : '—');
  res.locals.basHarf = (metin) => String(metin ?? '').split(/[\s/-]+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toLocaleUpperCase('tr');
  next();
});

app.get('/saglik', (_req, res) => res.json({ durum: 'calisiyor', surum: '1.1.0' }));
app.use(oidc);
app.use(giris);
app.use(portal);
app.use(yonetim);

app.use((req, res) => res.status(404).render('hata', { baslik: 'Sayfa bulunamadı', mesaj: 'Aradığınız sayfa yok.', kod: '404' }));
app.use((err, req, res, _next) => {
  // Hata ayrıntısı loglanır ama gövde (parola olabilir) loglanmaz.
  console.error(`[hata] ${req.method} ${req.path}: ${err.message}`);
  res.status(500).render('hata', { baslik: 'Beklenmeyen hata', mesaj: 'İşlem tamamlanamadı. Yeniden deneyin.', kod: '500' });
});

app.listen(ayarlar.port, () => {
  console.log(`TekSifre çalışıyor: ${ayarlar.issuer}`);
  console.log(`  Üniversite API: ${ayarlar.uniApiAdresi}`);
  console.log(`  Demo modu: ${ayarlar.demoModu ? 'AÇIK (yalnızca yerel geliştirme)' : 'kapalı'}`);
  console.log(`  Kayıtlı otomasyonlar: ${yuklenen.length ? yuklenen.join(', ') : '(yok — istemciler/ klasörüne teksifre-istemci.json ekleyin)'}`);
});
