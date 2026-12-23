# TekSifre

Üniversite otomasyonları için tek oturum açma (SSO) sunucusu. Kullanıcı bir kez giriş yapar, yetkili olduğu bütün otomasyonlara yeniden şifre yazmadan geçer. Bir yerden çıkınca hepsinden çıkar.

TekSifre, **OpenID Connect** standardıyla çalışan bir kimlik sağlayıcıdır. Şifreyi üniversitenin kimlik servisi doğrular; TekSifre şifreyi saklamaz, otomasyonlar da görmez.

> Bu depo Selçuk Üniversitesi Bilgisayar Mühendisliği bitirme projesidir, üniversitenin resmî bir hizmeti değildir. Üniversite adı ve logosu Selçuk Üniversitesi'ne aittir. Depodaki kişiler ve hesaplar kurgusaldır.

![Giriş ekranı](belgeler/giris.png)

## Özellikler

**Tek oturum**
- Authorization Code + PKCE (S256) akışı, RS256 imzalı ID token, JWKS ve keşif uçları
- Tek çıkış: oturum kapanınca bağlı otomasyonlara imzalı back-channel logout bildirimi
- Role göre erişim: yetkisi olmayan kullanıcı otomasyona hiç ulaşmaz

**Güvenlik**
- Uygulama koduyla iki adımlı doğrulama (TOTP); kullanılmış kod ikinci kez kabul edilmez
- 5 hatalı denemede hesap kilidi, IP başına istek sınırı
- Tek kullanımlık yetkilendirme kodu; kod yeniden kullanılırsa verilen token iptal edilir
- CSRF koruması, içerik güvenlik politikası (CSP), HttpOnly çerezler
- Veritabanında istemci sırrı ve oturum çerezinin yalnızca SHA-256 özeti

**Ekranlar**
- Kullanıcı portalı: otomasyonlar, açık oturumlar, güvenlik ayarları
- Yönetim paneli: kullanıcılar, roller, otomasyonlar, oturumlar, 7 günlük giriş grafiği
- Denetim kaydı: filtreleme ve CSV olarak indirme
- Telefon uyumlu tasarım, açık ve koyu tema

| Portal | Yönetim paneli (örnek veri) |
| --- | --- |
| ![Portal](belgeler/portal.png) | ![Yönetim paneli](belgeler/yonetim.png) |
| **İki adımlı doğrulama** | **Koyu tema** |
| ![İki adımlı doğrulama](belgeler/guvenlik.png) | ![Koyu tema](belgeler/koyu-tema.png) |

## Hızlı başlangıç

Node.js 22.13 ya da üzeri gerekir. Veritabanı Node.js'in kendi SQLite modülüdür, ayrıca kurulmaz.

```bash
npm install
npm install --prefix ornek-uygulama
npm run demo
```

http://localhost:5000 adresini açın. Bu komut TekSifre'yi, kurgusal veriyle çalışan sahte üniversite API'sini ve örnek bir otomasyonu birlikte başlatır.

| Hesap | Şifre | Tür |
| --- | --- | --- |
| `akademik1` | `Demo2026!Sifre` | Akademisyen |
| `231101001` | `Demo2026!Sifre` | Öğrenci |
| `yonetici` | `Demo2026!Sifre` | Yönetim paneli |
| `233301901` | `Deneme2026!` | Sahte API üzerinden doğrulanan öğrenci |

Tek girişi denemek için `akademik1` ile girip **Örnek Otomasyon** kartına tıklayın.

## Nasıl çalışır?

```mermaid
sequenceDiagram
    actor K as Kullanıcı
    participant O as Otomasyon
    participant T as TekSifre
    participant U as Üniversite API
    K->>O: Sayfayı açar
    O->>T: Yönlendirir (code + PKCE)
    alt TekSifre oturumu yok
        T->>K: Giriş ekranı
        K->>T: E-posta ve şifre
        T->>U: Şifreyi doğrular
        U-->>T: Doğru ya da yanlış
    end
    T->>T: Rol kontrolü
    T-->>O: Tek kullanımlık kod
    O->>T: Kod + PKCE doğrulayıcı
    T-->>O: İmzalı ID token
    O-->>K: Giriş yapılmış sayfa
```

## Testler

```bash
npm test
```

Testler sunucuyu geçici bir veritabanıyla başlatır; giriş, OpenID Connect akışı, hesap kilidi, iki adımlı doğrulama ve yönetim yetkilerini HTTP üzerinden dener. GitHub Actions bunları `main` dalına yapılan her göndermede çalıştırır.

TekSifre, otomasyon gruplarının kullandığı [TekSifre kiti](https://github.com/SSO-Projects/teksifre-kit) sözleşmesine de uyar. Kitin test aracı 9 denetimin 9'undan geçer. `npm run demo` açıkken başka bir terminalde:

```bash
curl -LO https://github.com/SSO-Projects/teksifre-kit/releases/latest/download/teksifre-dogrula.mjs
npm run dogrula
```

## Yeni otomasyon bağlamak

Otomasyonun `teksifre-istemci.json` dosyasını `istemciler/` klasörüne koyup TekSifre'yi yeniden başlatın. Biçim için [örnek kayda](istemciler/ornek-uygulama.json), bağlantı kodu için [örnek otomasyona](ornek-uygulama/uygulama.js) bakın. `istemciler/` içindeki sırlar yalnızca yerel geliştirme içindir.

## Uçlar

| Uç | Adres |
| --- | --- |
| Keşif | `/.well-known/openid-configuration` |
| İmza anahtarları | `/.well-known/jwks` |
| Yetkilendirme | `/connect/authorize` |
| Token | `/connect/token` |
| Kullanıcı bilgisi | `/connect/userinfo` |
| Çıkış | `/connect/endsession` |

## Proje yapısı

| Yol | İçerik |
| --- | --- |
| `src/oidc.js` | OpenID Connect uçları |
| `src/giris.js`, `src/oturum.js` | Giriş, iki adımlı doğrulama, oturum ve tek çıkış |
| `src/kullanicilar.js` | Hesaplar, roller, kilitleme |
| `src/uniApi.js` | Üniversite API bağlantısı |
| `src/portal.js`, `src/yonetim.js` | Kullanıcı portalı ve yönetim paneli |
| `src/guvenlik.js`, `src/denetim.js` | Güvenlik katmanları ve denetim kaydı |
| `views/`, `public/` | Ekranlar (EJS) ve stil |
| `test/` | Otomatik testler |

## Canlı ortam ayarları

`.env.ornek` dosyasını `.env` adıyla kopyalayıp düzenleyin.

- `NODE_ENV=production`, `DEMO_MODU=kapali`, `TEKSIFRE_ISSUER=https://...`
- `UNI_API_ADRESI`: gerçek kimlik servisinin adresi
- `TEKSIFRE_SIR_<CLIENT_ID>`: her otomasyonun canlı sırrı (dosyaya yazılmaz)
- `ILK_YONETICI`: yönetim paneline ilk girecek kişinin e-postası

Yetkilendirme kodları ve token kayıtları bellekte tutulur, bu yüzden sistem tek sunucuyla çalışacak şekilde tasarlanmıştır. Birden çok sunucu için bu kayıtların Redis gibi ortak bir depoya taşınması gerekir.

## Teknolojiler

Node.js, Express, EJS, SQLite, jose (JWT), otplib (TOTP)
