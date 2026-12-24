// Şef servisi: tarif hakkında soru, tarifi değiştirme, haftalık menü, menüden tam tarif
// POST { islem: "esya", ne: [..], butce, mevcut, haric }  → mutfak eşyası önerileri
// POST { islem: "sor" | "degistir" | "menu" | "diyet" | "menuYemek" | "detay" | "sofra" | "asistan" | "neyesem" | "parti", ... }
// GET  ?islem=gunun  → günün tarifi (herkese aynı, gün boyu önbellekte)
// GET  ?islem=tarif&id=ab12cd34  → paylaşılan tarif (POST islem "paylas" ile kaydedilir)
// GET  ?islem=anahtar  → bildirim için genel anahtar
// POST { islem: "bildirim", id?, token?, abonelik?, tz, saat, urunler: [{ad, skt}] }  → bozulacak ürün bildirimi kaydı/güncelleme
// POST { islem: "bildirimSil", id, token }
// GET  ?islem=bildirimTara  → (her saat GitHub zamanlayıcısı çağırır) saati gelen telefonlara "yarın bozuluyor" bildirimi
// GET  ?islem=foto&q=rice+pudding  → gerçek yemek fotoğrafı: Unsplash (UNSPLASH_ACCESS_KEY) ya da Pexels (PEXELS_API_KEY)
import { sinirKontrol } from "./_limit.js";
import { oku, yaz, sil, birKez, kumeEkle, kumeCikar, kume, depoHazir } from "./_depo.js";
import crypto from "node:crypto";
import webpush from "web-push";
import { geminiGuvenli, geminiAkis, hataCevabi, tercihKurallari, temizListe, TARIF_SEMASI, TURK_MUTFAGI, KALITE, zevkNotu , dilIle } from "./_gemini.js";

const DEGISIKLIK = {
  "kolay": "daha kolay ve daha az adımlı yap",
  "saglikli": "daha sağlıklı yap (daha az yağ, şeker ve tuz; kızartma yerine fırın/haşlama)",
  "firinsiz": "fırın kullanmadan yap (tava, tencere ya da pişirmesiz)",
  "hizli": "toplam süreyi olabildiğince kısalt",
  "vejetaryen": "vejetaryen yap (et, tavuk, balık yerine uygun alternatifler)"
};

// Akışlı cevap: yapay zekâ listenin her öğesini bitirdikçe telefona bir satır (NDJSON) gönderir
async function akisGonder(res, ayar, { dogrula, satir, enFazla }) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  const yaz = o => res.write(JSON.stringify(o) + "\n");
  try {
    await geminiAkis(ayar, { dogrula, yaz: n => yaz(satir(n)), enFazla });
    yaz({ bitti: true });
  } catch (e) {
    yaz({ hata: (e && e.status && e.message) || "Yapay zekâ şu an cevap veremedi. Birazdan tekrar dene." });
  }
  return res.end();
}

// Yapay zekâ cevabını güvenli hale getirir (liste değilse listeye çevirir, bozuk tarifleri atar)
const metinListesi = x => (Array.isArray(x) ? x : typeof x === "string" ? x.split(/[,\n;]/) : []).map(v => String(v ?? "").trim()).filter(Boolean).slice(0, 20);
const gecerliTarifler = x => (Array.isArray(x) ? x : []).filter(t => t && typeof t === "object" && t.ad && Array.isArray(t.adimlar) && t.adimlar.length)
  .map(t => ({ ...t, malzemeler: metinListesi(t.malzemeler), adimlar: t.adimlar.map(a => String(a ?? "").trim()).filter(Boolean), eksik_malzemeler: metinListesi(t.eksik_malzemeler) }));

// İstemciden gelen tarifi güvenli ve kısa bir metne çevirir
function tarifMetni(t) {
  if (!t || typeof t !== "object") return "";
  const k = (v, n) => String(v ?? "").slice(0, n);
  return [
    `Tarif: ${k(t.ad, 80)} (${k(t.sure, 20)}, ${k(t.zorluk, 10)})`,
    "Malzemeler: " + temizListe(t.malzemeler, 25).join("; "),
    "Adımlar: " + (Array.isArray(t.adimlar) ? t.adimlar : []).slice(0, 12).map((a, i) => `${i + 1}) ${k(a, 300)}`).join(" ")
  ].join("\n");
}

const AYLAR = ["Ocak","Şubat","Mart","Nisan","Mayıs","Haziran","Temmuz","Ağustos","Eylül","Ekim","Kasım","Aralık"];
const GUNLER = ["Pazar","Pazartesi","Salı","Çarşamba","Perşembe","Cuma","Cumartesi"];
const KATEGORI = ["kahvaltılık", "ana yemek", "çorba", "zeytinyağlı", "hamur işi", "tatlı", "ana yemek"];

// İstanbul saatine göre bugünün tarihi ve gece yarısına kalan saniye
function istanbulBugun() {
  const s = new Date(Date.now() + 3 * 3600 * 1000);
  const tarih = s.toISOString().slice(0, 10);
  const kalan = 86400 - (s.getUTCHours() * 3600 + s.getUTCMinutes() * 60 + s.getUTCSeconds());
  return { tarih, kalan, ay: s.getUTCMonth(), gun: s.getUTCDay(), sira: Math.floor(s.getTime() / 86400000) };
}

async function gununTarifi(req, res) {
  const b = istanbulBugun();
  // Herkes aynı adresi kullansın ki Vercel cevabı gün boyu saklasın (yapay zekâ günde birkaç kez çalışır)
  if (req.query?.tarih !== b.tarih) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ tarih: b.tarih, yonlendir: true });
  }
  const sinir = sinirKontrol(req, "gunun", 20, 5);
  if (sinir) return res.status(429).json({ hata: sinir });
  const kategori = KATEGORI[b.sira % KATEGORI.length];
  const prompt = `Sen Türk ev mutfağını çok iyi bilen bir şefsin. Bugün ${b.tarih}, ${AYLAR[b.ay]} ayı, ${GUNLER[b.gun]}.
"Günün Tarifi" olarak tek bir ${kategori} tarifi seç: mevsimine uygun (${AYLAR[b.ay]} ayında bol bulunan malzemeler), herkesin evinde kolayca yapabileceği, sevilen bir Türk ev yemeği.
Çok bilinen klasiklerden ya da yöresel güzel lezzetlerden olabilir. Seçimini tarihe göre çeşitlendir (seçim kodu: ${b.sira % 97}).
${TURK_MUTFAGI}
Malzeme miktarları 4 kişilik olsun. "eksik_malzemeler" boş liste olsun.
SADECE tek bir JSON nesnesi döndür:
${TARIF_SEMASI}
Hepsi Türkçe olsun.`;
  try {
    const tarif = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 1.0, maxTokens: 2048 }, { dogrula: t => { const x = Array.isArray(t) ? t[0] : t; return !!(x && x.ad && Array.isArray(x.adimlar) && x.adimlar.length); } });
    const t = Array.isArray(tarif) ? tarif[0] : tarif;
    if (!t || !t.ad) throw new Error("boş tarif");
    res.setHeader("Cache-Control", `public, max-age=0, s-maxage=${Math.max(60, b.kalan)}, stale-while-revalidate=600`);
    return res.status(200).json({ tarih: b.tarih, tarif: t });
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    return hataCevabi(res, e);
  }
}

// Unsplash: ücretsiz ve izinli gerçek fotoğraflar (https://unsplash.com/developers)
// Kurallar: fotoğraf Unsplash adresinden gösterilir, fotoğrafçı ve Unsplash bağlantılı olarak belirtilir.
const UTM = "utm_source=dolapta_ne_var&utm_medium=referral";
async function unsplashFotosu(q, key) {
  const r = await fetch(`https://api.unsplash.com/search/photos?per_page=12&orientation=landscape&content_filter=high&query=${encodeURIComponent(q + " food")}`, {
    headers: { Authorization: `Client-ID ${key}`, "Accept-Version": "v1" }, signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) { console.error("Unsplash hatası:", r.status); return { hata: true }; }
  const sonuclar = (await r.json())?.results || [];
  if (!sonuclar.length) return null;
  // İlk sonuç her zaman en uygun değil: açıklaması aranan yemeğe en çok benzeyen fotoğrafı seç
  const ONEMSIZ = new Set(["food", "dish", "with", "and", "the", "in", "on", "of", "a", "bowl", "plate", "homemade", "turkish", "traditional"]);
  const kelimeler = q.toLowerCase().split(/\s+/).filter(w => w.length > 2 && !ONEMSIZ.has(w));
  const puanla = (p, sira) => {
    const metin = [p.alt_description, p.description, ...(p.tags || []).map(t => t.title)].filter(Boolean).join(" ").toLowerCase();
    let puan = 0;
    kelimeler.forEach((w, i) => { if (metin.includes(w)) puan += i < 2 ? 3 : 2; });
    if (/\b(person|woman|man|people|hand|hands|restaurant interior|menu|market|shop)\b/.test(metin)) puan -= 2;
    const oran = p.width / p.height; if (oran > 1.2 && oran < 1.8) puan += 1;
    return puan - sira * 0.15; // eşitlikte Unsplash'in sırası
  };
  const p = sonuclar.map((x, i) => ({ x, puan: puanla(x, i) })).sort((a, b) => b.puan - a.puan)[0].x;
  // Unsplash kuralı: kullanılan fotoğraf için "download" adresine haber ver (fotoğraf depoda saklandığı için her fotoğrafta bir kez olur)
  if (p.links?.download_location) fetch(p.links.download_location, { headers: { Authorization: `Client-ID ${key}`, "Accept-Version": "v1" }, signal: AbortSignal.timeout(4000) }).catch(() => {});
  return { url: p.urls.regular, kucuk: p.urls.small, kredi: p.user?.name || "Unsplash", link: `${p.user?.links?.html || "https://unsplash.com"}?${UTM}`, kaynak: "Unsplash", kaynakLink: `https://unsplash.com/?${UTM}`, renk: p.color };
}

// Buzdolabı için tek bir malzemenin beyaz zeminli gerçek fotoğrafı (raflarda "kesilmiş" gibi durur).
// Beyaz zemin bulunamazsa fotoğraf vermeyiz; uygulama o malzemede çizimi gösterir.
const aydinlik = hex => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ""); if (!m) return 0; const n = parseInt(m[1], 16); return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255; };
const INSANLI = /\b(person|people|woman|man|men|women|girl|boy|hand|hands|holding|child|face)\b/i;
async function malzemeFotosu(req, res) {
  const q = String(req.query?.q || "").toLocaleLowerCase("tr").replace(/[^\p{L}\p{N} '-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  const dil = req.query?.dil === "tr" ? "tr" : "en";
  const uKey = process.env.UNSPLASH_ACCESS_KEY;
  if (!q || !uKey) { res.setHeader("Cache-Control", "public, max-age=0, s-maxage=600"); return res.status(200).json({ url: null, anahtar: !!uKey }); }
  const anahtar = `dnv:mfoto:${dil}:${q}`;
  const sakla = (v, sn) => { res.setHeader("Cache-Control", `public, max-age=86400, s-maxage=${sn}`); return res.status(200).json(v); };
  try {
    if (depoHazir()) { const v = await oku(anahtar); if (v) return sakla(v, 604800); }
  } catch (e) { console.error(e); }
  const sinir = sinirKontrol(req, "foto-ara", 150, 30);
  if (sinir) return res.status(429).json({ url: null, gecici: true });
  try {
    const sorgu = dil === "tr" ? `${q} beyaz arka plan` : `${q} isolated white background`;
    const r = await fetch(`https://api.unsplash.com/search/photos?per_page=20&content_filter=high&query=${encodeURIComponent(sorgu)}${dil === "tr" ? "&lang=tr" : ""}`, {
      headers: { Authorization: `Client-ID ${uKey}`, "Accept-Version": "v1" }, signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) { console.error("Unsplash hatası:", r.status); res.setHeader("Cache-Control", "no-store"); return res.status(200).json({ url: null, gecici: true }); }
    const sonuc = (await r.json())?.results || [];
    // İlk sıralardaki, zemini en açık ve içinde insan olmayan fotoğraf
    const p = sonuc.slice(0, 12).filter(x => aydinlik(x.color) >= 0.8 && !INSANLI.test(`${x.alt_description || ""} ${x.description || ""}`))
      .sort((a, b) => aydinlik(b.color) - aydinlik(a.color))[0];
    const v = p ? { url: `${p.urls.raw}&w=320&h=320&fit=crop&crop=entropy&auto=format&q=70`, kredi: p.user?.name || "Unsplash", link: `${p.user?.links?.html || "https://unsplash.com"}?${UTM}`, kaynak: "Unsplash", kaynakLink: `https://unsplash.com/?${UTM}`, renk: p.color } : { url: null };
    try { if (depoHazir()) await yaz(anahtar, v, v.url ? 30 * 86400 : 7 * 86400); } catch (e) { console.error(e); }
    return sakla(v, 604800);
  } catch (e) { console.error(e); res.setHeader("Cache-Control", "no-store"); return res.status(200).json({ url: null, gecici: true }); }
}

async function yemekFotosu(req, res) {
  if (req.query?.tur === "malzeme") return malzemeFotosu(req, res);
  const q = String(req.query?.q || "").replace(/[^\p{L}\p{N} '-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const uKey = process.env.UNSPLASH_ACCESS_KEY;
  const key = process.env.PEXELS_API_KEY;
  if (q && uKey) {
    const sinir = sinirKontrol(req, "foto-ara", 150, 30);
    if (sinir) return res.status(429).json({ url: null, gecici: true });
    try {
      // Bulunamazsa aramayı sadeleştir: "turkish rice pudding sutlac" → "rice pudding sutlac" → "rice pudding"
      const sade = q.replace(/\b(turkish|traditional|homemade|classic|style|authentic)\b/gi, " ").replace(/\s+/g, " ").trim();
      const denemeler = [...new Set([q, sade, sade.split(" ").slice(0, 2).join(" "), sade.split(" ").slice(-2).join(" ")])].filter(x => x.length > 2);
      // Önce kalıcı depoya bak: her fotoğraf Unsplash'ten bir kez istenir (saatlik 50 sınırı + her yayında silinen CDN önbelleği yüzünden)
      const depoAnahtar = "foto:" + q.toLowerCase();
      if (depoHazir()) {
        try {
          const kayit = await oku(depoAnahtar);
          if (kayit) { res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800"); return res.status(200).json(kayit.url ? kayit : { url: null }); }
        } catch (e) { console.error("Foto deposu okunamadı:", e.message); }
      }
      let f = null;
      for (const d of denemeler.slice(0, 3)) { f = await unsplashFotosu(d, uKey); if (f) break; }
      if (depoHazir() && (!f || !f.hata)) {
        // Bulunanı 90 gün, bulunamayanı 7 gün sakla
        try { await yaz(depoAnahtar, f || { url: null }, f ? 90 * 86400 : 7 * 86400); } catch (e) { console.error("Foto deposuna yazılamadı:", e.message); }
      }
      if (f && f.hata && depoHazir()) {
        // Unsplash sınırı doldu: aynı yemeğin sade adıyla daha önce bulunmuş bir fotoğraf varsa onu ver
        for (const d of denemeler.slice(1)) {
          try { const k = await oku("foto:" + d.toLowerCase()); if (k && k.url) { res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=3600"); return res.status(200).json(k); } } catch (e) { break; }
        }
      }
      if (f && !f.hata) {
        // Aynı yemek için bir hafta tekrar sorma (Unsplash'in saatlik sınırını korur)
        res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800");
        return res.status(200).json(f);
      }
      // Unsplash sınırı dolduysa ya da bulamadıysa Pexels'e geç (anahtar varsa)
      if (!key) {
        if (f && f.hata) { res.setHeader("Cache-Control", "no-store"); return res.status(200).json({ url: null, gecici: true }); }
        res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800");
        return res.status(200).json({ url: null });
      }
    } catch (e) { console.error(e); if (!key) { res.setHeader("Cache-Control", "no-store"); return res.status(200).json({ url: null, gecici: true }); } }
  }
  if (!q || !key) {
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=600");
    return res.status(200).json({ url: null, anahtar: !!key });
  }
  const sinir = sinirKontrol(req, "foto-ara", 150, 30);
  if (sinir) return res.status(429).json({ url: null });
  try {
    const r = await fetch(`https://api.pexels.com/v1/search?per_page=3&orientation=landscape&query=${encodeURIComponent(q + " food")}`, {
      headers: { Authorization: key }, signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) { console.error("Pexels hatası:", r.status); res.setHeader("Cache-Control", "no-store"); return res.status(200).json({ url: null }); }
    const p = (await r.json())?.photos?.[0];
    // Aynı yemek için bir hafta tekrar sorma (Pexels kotası dostu)
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800");
    if (!p) return res.status(200).json({ url: null });
    return res.status(200).json({ url: p.src.large, kucuk: p.src.medium, kredi: p.photographer, link: p.url, kaynak: "Pexels", kaynakLink: "https://www.pexels.com", renk: p.avg_color });
  } catch (e) {
    console.error(e); res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ url: null });
  }
}

// Paylaşılan tarifi kısaltılmış haliyle saklar (Dolapta'ya ayrılmış "dnv:tarif:" anahtarları, 180 gün)
const PAYLAS_SURE = 180 * 86400;
const kisa = (v, n) => String(v ?? "").slice(0, n);
function paylasimTarifi(t) {
  if (!t || typeof t !== "object" || !t.ad || !Array.isArray(t.adimlar)) return null;
  const foto = t.foto && /^https:\/\/(images\.unsplash\.com|images\.pexels\.com)\//.test(String(t.foto.url || "")) ? { url: kisa(t.foto.url, 600), kucuk: kisa(t.foto.kucuk, 600), kredi: kisa(t.foto.kredi, 80), link: kisa(t.foto.link, 300), kaynak: kisa(t.foto.kaynak, 20), kaynakLink: kisa(t.foto.kaynakLink, 200), renk: kisa(t.foto.renk, 10) } : undefined;
  return {
    ad: kisa(t.ad, 80), emoji: kisa(t.emoji, 8), tur: kisa(t.tur, 10), ogun: kisa(t.ogun, 20), sure: kisa(t.sure, 20), zorluk: kisa(t.zorluk, 10), aciklama: kisa(t.aciklama, 200),
    mutfak: kisa(t.mutfak, 40), bayrak: kisa(t.bayrak, 8), yore: kisa(t.yore, 30), gorsel: kisa(t.gorsel, 80),
    besin: t.besin && typeof t.besin === "object" ? { kalori: +t.besin.kalori || undefined, protein: +t.besin.protein || undefined, karbonhidrat: +t.besin.karbonhidrat || undefined, yag: +t.besin.yag || undefined } : undefined,
    maliyet: t.maliyet && typeof t.maliyet === "object" && +t.maliyet.toplam > 0 ? { toplam: Math.round(+t.maliyet.toplam), kisiBasi: Math.round(+t.maliyet.kisiBasi) || undefined } : undefined,
    malzemeler: temizListe(t.malzemeler, 30, 120), eksik_malzemeler: [], adimlar: (t.adimlar || []).slice(0, 15).map(a => kisa(a, 400)).filter(Boolean), foto
  };
}

// ---- Bozulacak ürün bildirimi ----
// Telefon sadece son kullanma tarihi olan ürünlerin adını ve tarihini gönderir (en fazla 60 ürün); 90 gün güncellenmezse silinir.
const BIL_SURE = 90 * 86400;
async function vapid() {
  let v = await oku("vapid");
  if (!v) { v = webpush.generateVAPIDKeys(); await yaz("vapid", v); }
  return v;
}
const tarihGecerli = t => /^\d{4}-\d{2}-\d{2}$/.test(String(t || ""));
function bilUrunler(x) {
  return (Array.isArray(x) ? x : []).filter(u => u && tarihGecerli(u.skt)).slice(0, 60).map(u => ({ ad: String(u.ad ?? "").replace(/\s+/g, " ").trim().slice(0, 40), skt: u.skt })).filter(u => u.ad);
}
const gecerliAbonelik = a => a && typeof a.endpoint === "string" && /^https:\/\//.test(a.endpoint) && a.endpoint.length < 800 && a.keys && typeof a.keys.p256dh === "string" && typeof a.keys.auth === "string" ? { endpoint: a.endpoint, keys: { p256dh: a.keys.p256dh.slice(0, 200), auth: a.keys.auth.slice(0, 100) } } : null;
async function bildirimKaydet(req, res, b) {
  if (!depoHazir()) return res.status(503).json({ hata: "Bildirimler için sunucuda veri deposu bağlı değil." });
  const sinir = sinirKontrol(req, "bildirim", 120, 20);
  if (sinir) return res.status(429).json({ hata: sinir });
  let id = String(b.id || ""), kayit = /^[A-Za-z0-9_-]{12}$/.test(id) ? await oku("dnv:bil:" + id) : null;
  if (kayit && kayit.token !== String(b.token || "")) kayit = null;
  const abonelik = gecerliAbonelik(b.abonelik);
  if (!kayit) {
    if (!abonelik) return res.status(404).json({ hata: "Bildirim kaydı bulunamadı.", yeniden: true });
    id = crypto.randomBytes(9).toString("base64url");
    kayit = { token: crypto.randomBytes(18).toString("base64url"), t: Date.now() };
  }
  if (abonelik) kayit.push = abonelik;
  const tz = Number(b.tz);
  kayit.tz = Number.isFinite(tz) && Math.abs(tz) <= 840 ? Math.round(tz) : 180;
  kayit.saat = Number.isInteger(+b.saat) && +b.saat >= 6 && +b.saat <= 22 ? +b.saat : 10;
  kayit.urunler = bilUrunler(b.urunler);
  kayit.guncel = Date.now();
  await yaz("dnv:bil:" + id, kayit, BIL_SURE);
  await kumeEkle("dnv:biller", id);
  return res.status(200).json({ id, token: kayit.token });
}
const gunEkle = (gun, n) => new Date(Date.parse(gun + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
async function bildirimTara() {
  if (!depoHazir()) return 0;
  const v = await vapid();
  webpush.setVapidDetails("https://dolapta-ne-var-three.vercel.app", v.publicKey, v.privateKey);
  let gonderilen = 0;
  for (const id of await kume("dnv:biller")) {
    const k = await oku("dnv:bil:" + id);
    if (!k || !k.push) { await kumeCikar("dnv:biller", id); continue; }
    const yerel = new Date(Date.now() + (k.tz ?? 180) * 60000), bugun = yerel.toISOString().slice(0, 10), saat = yerel.getUTCHours();
    // Seçilen saatten sonraki ilk taramada, günde bir kez; gece rahatsız etme
    if (saat < (k.saat ?? 10) || saat >= 22) continue;
    const yarin = gunEkle(bugun, 1);
    const yakin = (k.urunler || []).filter(u => u.skt >= bugun && u.skt <= yarin).sort((a, b) => a.skt.localeCompare(b.skt));
    if (!yakin.length) continue;
    if (!(await birKez(`dnv:bh:${id}:${bugun}`, 2 * 86400))) continue;
    const bugunku = yakin.filter(u => u.skt === bugun);
    const ilk = yakin[0], ad = ilk.ad.charAt(0).toLocaleUpperCase("tr") + ilk.ad.slice(1);
    const baslik = yakin.length === 1 ? `${ad} ${ilk.skt === bugun ? "bugün" : "yarın"} bozuluyor` : `${yakin.length} ürün bozulmak üzere`;
    const govde = yakin.length === 1 ? "Bozulmadan bir tarif bulalım mı? Dokun, hemen önereyim." : `${yakin.slice(0, 4).map(u => u.ad).join(", ")}${yakin.length > 4 ? "…" : ""}${bugunku.length ? ` (${bugunku.length} tanesi bugün)` : ""}. Dokun, bunlarla tarif önereyim.`;
    try {
      await webpush.sendNotification(k.push, JSON.stringify({ uygulama: "dolapta", baslik, govde, url: "/?acil=1", tag: "dnv-skt-" + bugun }), { TTL: 6 * 3600, urgency: "normal" });
      gonderilen++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { await sil("dnv:bil:" + id); await kumeCikar("dnv:biller", id); }
      else console.error("Bildirim gönderilemedi:", e.statusCode || e.message);
    }
  }
  return gonderilen;
}

async function handler(req, res) {
  if (req.method === "GET" && req.query?.islem === "foto") return yemekFotosu(req, res);
  if (req.method === "GET" && req.query?.islem === "anahtar") {
    if (!depoHazir()) return res.status(503).json({ hata: "Bildirimler için sunucuda veri deposu bağlı değil." });
    try { return res.status(200).json({ anahtar: (await vapid()).publicKey }); } catch (e) { console.error(e); return res.status(500).json({ hata: "Şu an olmadı, tekrar dene." }); }
  }
  if (req.method === "GET" && req.query?.islem === "bildirimTara") {
    try { return res.status(200).json({ tamam: true, gonderilen: await bildirimTara() }); } catch (e) { console.error(e); return res.status(500).json({ hata: "Tarama yapılamadı." }); }
  }
  if (req.method === "POST" && req.body?.islem === "bildirim") {
    try { return await bildirimKaydet(req, res, req.body); } catch (e) { console.error(e); return res.status(500).json({ hata: "Bildirim şu an kaydedilemedi." }); }
  }
  if (req.method === "POST" && req.body?.islem === "bildirimSil") {
    try {
      const b = req.body, id = String(b.id || ""), k = /^[A-Za-z0-9_-]{12}$/.test(id) && depoHazir() ? await oku("dnv:bil:" + id) : null;
      if (k && k.token === String(b.token || "")) { await sil("dnv:bil:" + id); await kumeCikar("dnv:biller", id); }
      return res.status(200).json({ tamam: true });
    } catch (e) { console.error(e); return res.status(500).json({ hata: "Şu an olmadı." }); }
  }
  if (req.method === "GET" && req.query?.islem === "tarif") {
    const id = String(req.query?.id || "");
    if (!/^[A-Za-z0-9_-]{6,16}$/.test(id) || !depoHazir()) return res.status(404).json({ hata: "Tarif bulunamadı." });
    try {
      const t = await oku("dnv:tarif:" + id);
      if (!t) return res.status(404).json({ hata: "Bu tarifin süresi dolmuş ya da silinmiş." });
      res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400");
      return res.status(200).json({ tarif: t });
    } catch (e) { console.error(e); return res.status(500).json({ hata: "Tarif şu an açılamadı." }); }
  }
  if (req.method === "GET" && req.query?.islem === "gunun") {
    if (!process.env.GEMINI_API_KEY) return res.status(500).json({ hata: "Sunucuda GEMINI_API_KEY ayarlanmamış." });
    return gununTarifi(req, res);
  }
  if (req.method !== "POST") return res.status(405).json({ hata: "Sadece POST isteği kabul edilir." });
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({ hata: "Sunucuda GEMINI_API_KEY ayarlanmamış." });
  const b = req.body || {};

  try {
    if (b.islem === "esya") {
      const sinir = sinirKontrol(req, "esya", 25, 6);
      if (sinir) return res.status(429).json({ hata: sinir });
      const NE = { "kolay": "yemek pişirmeyi kolaylaştıran ve hızlandıran şeyler", "tatli": "tatlı, kek ve hamur işi yapmak için", "kahve": "kahve ve çay keyfi için", "saglikli": "sağlıklı ve az yağlı pişirmek için", "kahvalti": "kahvaltı hazırlamak için", "duzen": "saklama, düzen ve dolap organizasyonu için", "ilk": "yeni bir eve taşınan birinin ilk mutfağı için temel şeyler", "pratik": "küçük, pratik ve akıllıca mutfak aletleri", "hediye": "birine hediye edilebilecek şık mutfak eşyaları" };
      const BUTCE = { "500": "en fazla 500 TL", "1500": "500 ile 1.500 TL arası", "3000": "1.500 ile 3.000 TL arası", "7500": "3.000 ile 7.500 TL arası", "7500+": "7.500 TL ve üzeri" };
      const ne = temizListe(b.ne, 9).filter(x => NE[x]);
      const butce = BUTCE[b.butce] || "";
      const mevcut = temizListe(b.mevcut, 15, 40);
      const haric = temizListe(b.haric, 30, 60);
      const prompt = `Sen Türkiye'de yaşayan, mutfak eşyalarını çok iyi bilen, dürüst bir alışveriş danışmanısın.
Kullanıcı mutfağına bir şeyler almak istiyor.
${ne.length ? `Aradığı: ${ne.map(x => NE[x]).join("; ")}.` : "Özel bir isteği yok; çoğu evde işe yarayan, çok kullanılan şeyler öner."}
${butce ? `Her önerinin fiyatı ${butce} olsun, bütçenin dışına ÇIKMA.` : "Bütçe belirtilmedi; ucuzdan pahalıya farklı fiyatlarda öner."}
${mevcut.length ? `Bunlar zaten evinde VAR, bunları ve aynı işi gören şeyleri önerme: ${mevcut.join(", ")}.` : ""}
${haric.length ? `Bunları daha önce önerdin, tekrar önerme: ${haric.join(", ")}.` : ""}
6 öneri ver. Kurallar:
- Gerçekten işe yarayan, sık kullanılacak, Türkiye'de kolayca bulunan şeyler öner. Bir kere kullanılıp dolapta kalacak gereksiz aletler önerme.
- Ürün adları NET ve MARKASIZ olsun (ör. "döküm tava", "el blenderı seti", "cam saklama kabı seti").
- 6 öneri birbirinden farklı türde olsun.
- Fiyatlar 2026 Türkiye fiyatlarıyla yaklaşık ve gerçekçi olsun.
- "neden" kısmında bunun ne işe yaradığını ve hangi yemeklerde kolaylık sağladığını 1-2 kısa, samimi cümleyle anlat.
SADECE geçerli bir JSON dizisi döndür. Her öğe: {"ad": ürün adı (en fazla 6 kelime), "fiyat": "600-900 ₺" gibi aralık, "etiket": "Çok kullanılır"|"Bütçe dostu"|"Zaman kazandırır"|"Sağlıklı"|"Uzun ömürlü"|"Pratik", "neden": 1-2 cümle, "ipucu": alırken nelere dikkat etmeli (1 kısa cümle), "arama": online mağazada aranacak 2-4 kelime, "gorsel": Unsplash'te fotoğraf bulmak için 2-3 kelimelik İNGİLİZCE ürün adı (ör. "cast iron pan")}
Hepsi Türkçe olsun.`;
      const liste = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 1.0, maxTokens: 3000 }, { dogrula: m => Array.isArray(m) && m.some(x => x && x.ad), sure: 40000 });
      const k = (v, n) => String(v ?? "").replace(/[<>]/g, "").trim().slice(0, n);
      const ETIKET = ["Çok kullanılır", "Bütçe dostu", "Zaman kazandırır", "Sağlıklı", "Uzun ömürlü", "Pratik"];
      const oneriler = liste.filter(x => x && x.ad).slice(0, 8).map(x => ({ ad: k(x.ad, 60), fiyat: k(x.fiyat, 30), etiket: ETIKET.includes(x.etiket) ? x.etiket : "", neden: k(x.neden, 300), ipucu: k(x.ipucu, 200), arama: k(x.arama || x.ad, 60), gorsel: k(x.gorsel, 50) }));
      return res.status(200).json({ oneriler });
    }

    if (b.islem === "sor") {
      const sinir = sinirKontrol(req, "sef", 40, 8);
      if (sinir) return res.status(429).json({ hata: sinir });
      const soru = String(b.soru || "").trim().slice(0, 300);
      if (!soru) return res.status(400).json({ hata: "Bir soru yaz." });
      const gecmis = (Array.isArray(b.gecmis) ? b.gecmis : []).slice(-6)
        .map(m => `${m.kim === "sef" ? "Şef" : "Kullanıcı"}: ${String(m.metin || "").slice(0, 400)}`).join("\n");
      const prompt = `Sen sıcakkanlı, pratik bir Türk ev şefisin. Kullanıcı şu tarifi yapıyor:
${tarifMetni(b.tarif)}
${gecmis ? "Önceki konuşma:\n" + gecmis : ""}
Kullanıcının sorusu: ${soru}
Kısa, net ve uygulanabilir Türkçe cevap ver (en fazla 4-5 cümle). Yemekle ilgisiz sorularda nazikçe tarife dön. Sadece düz metin yaz, başlık ya da madde işareti kullanma.`;
      const cevap = await geminiGuvenli({ parts: [{ text: prompt }], json: false, temperature: 0.6, maxTokens: 600, timeout: 30000 }, { sure: 45000 });
      return res.status(200).json({ cevap });
    }

    if (b.islem === "degistir") {
      const sinir = sinirKontrol(req, "sef", 40, 8);
      if (sinir) return res.status(429).json({ hata: sinir });
      const ne = DEGISIKLIK[b.nasil];
      if (!ne) return res.status(400).json({ hata: "Geçersiz değişiklik." });
      const prompt = `Sen pratik bir Türk ev aşçısısın. Aşağıdaki tarifi ${ne}.
${tarifMetni(b.tarif)}
${tercihKurallari(b.tercih)}
Yemeğin ruhunu koru. Gerekirse adını da uygun şekilde değiştir.
SADECE tek bir JSON nesnesi döndür:
${TARIF_SEMASI}
Hepsi Türkçe olsun.`;
      const tarif = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.7, maxTokens: 2048 }, { dogrula: t => { const x = Array.isArray(t) ? t[0] : t; return !!(x && x.ad && Array.isArray(x.adimlar) && x.adimlar.length); } });
      return res.status(200).json({ tarif: Array.isArray(tarif) ? tarif[0] : tarif });
    }

    if (b.islem === "menu") {
      const sinir = sinirKontrol(req, "menu", 6, 2);
      if (sinir) return res.status(429).json({ hata: sinir });
      const malz = temizListe(b.malzemeler);
      const ramazan = !!b.ramazan;
      const prompt = `Sen pratik bir Türk ev aşçısısın. Pazartesiden pazara 7 günlük ev menüsü hazırla: her gün ${ramazan ? "1 sahur ve 1 iftar (Ramazan menüsü: sahurda tok tutan ve susatmayan yemekler, iftarda çorba ağırlıklı geleneksel sofra)" : "1 kahvaltı, 1 öğle yemeği (pratik, hafif ya da işe/okula götürülebilir) ve 1 akşam yemeği"}.
${malz.length ? `Evdeki malzemeler: ${malz.join(", ")}. Bunları öncelikle kullan.` : ""}
${tercihKurallari(b.tercih)}
Yemekler birbirini tekrar etmesin, Türk mutfağı ağırlıklı ama çeşitli olsun, hafta içi pratik, hafta sonu biraz daha özel.
Ayrıca evde olmayan ve menü için alınması gereken temel malzemelerin listesini çıkar (en fazla 20).
SADECE şu JSON nesnesini döndür:
{"gunler": [{"gun": "Pazartesi", "kahvalti": {"ad": string, "emoji": tek emoji, "kisa": kısa tanım (en fazla 8 kelime), "gorsel": fotoğraf aramak için İngilizce kısa ifade (örn. "turkish menemen eggs")}, "ogle": {"ad": string, "emoji": tek emoji, "kisa": kısa tanım, "gorsel": İngilizce kısa ifade}, "aksam": {"ad": string, "emoji": tek emoji, "kisa": kısa tanım, "gorsel": İngilizce kısa ifade}}], "alisveris": string listesi}
Yemekler gerçek, bilinen yemekler olsun; tuhaf karışımlar uydurma.
${ramazan ? '"kahvalti" alanına sahur yemeğini, "aksam" alanına iftar yemeğini yaz, "ogle" alanını boş nesne bırak.' : ""}
Hepsi Türkçe olsun.`;
      if (b.akis) {
        // Gün gün gelsin: önce 7 gün nesnesi, en sonda alışveriş nesnesi
        const akisPrompt = prompt.replace(/SADECE şu JSON nesnesini döndür:\n\{"gunler": \[(.*)\], "alisveris": string listesi\}/s,
          'SADECE bir JSON DİZİSİ döndür. Dizinin ilk 7 öğesi sırayla günler olsun, her biri şu biçimde: $1. Dizinin EN SON öğesi ayrı bir nesne olsun: {"alisveris": string listesi}.');
        const gunDogru = n => !!(n && n.gun && (n.kahvalti || n.aksam));
        return akisGonder(res, { parts: [{ text: akisPrompt }], temperature: 0.9, maxTokens: 4500 }, {
          enFazla: 8,
          dogrula: n => gunDogru(n) || (n && Array.isArray(n.alisveris)),
          satir: n => Array.isArray(n.alisveris) && !n.gun ? { alisveris: metinListesi(n.alisveris) } : { gun: n }
        });
      }
      const menu = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.9, maxTokens: 4500 }, { dogrula: m => !!(m && Array.isArray(m.gunler) && m.gunler.length >= 5) });
      if (menu && typeof menu === "object") menu.ramazan = ramazan;
      return res.status(200).json({ menu });
    }

    if (b.islem === "menuYemek") {
      const sinir = sinirKontrol(req, "sef", 40, 8);
      if (sinir) return res.status(429).json({ hata: sinir });
      const OGUN = { kahvalti: b.ramazan ? "sahur" : "kahvaltı", ogle: "öğle yemeği", aksam: b.ramazan ? "iftar" : "akşam yemeği" };
      const ogun = OGUN[b.ogun]; if (!ogun) return res.status(400).json({ hata: "Geçersiz öğün." });
      const mevcut = temizListe(b.mevcut, 30, 60), malz = temizListe(b.malzemeler);
      const prompt = `Sen pratik bir Türk ev aşçısısın. Haftalık menüde ${String(b.gun || "").slice(0, 12)} günü için yeni bir ${ogun} öner.
Menüde zaten olan yemekler (bunlardan FARKLI olsun): ${mevcut.join(", ") || "yok"}.
${malz.length ? `Evdeki malzemeler: ${malz.join(", ")}. Mümkünse bunları kullan.` : ""}
${tercihKurallari(b.tercih)}
Gerçek, bilinen bir yemek öner; tuhaf karışımlar uydurma.
SADECE şu JSON nesnesini döndür: {"ad": string, "emoji": tek emoji, "kisa": en fazla 8 kelimelik tanım, "gorsel": fotoğraf aramak için İngilizce kısa ifade}`;
      const yemek = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 1.0, maxTokens: 400, timeout: 25000 }, { sure: 40000, dogrula: x => !!(x && x.ad) });
      return res.status(200).json({ yemek: { ad: String(yemek.ad), emoji: yemek.emoji, kisa: yemek.kisa, gorsel: yemek.gorsel } });
    }

    if (b.islem === "sofra") {
      const sinir = sinirKontrol(req, "menu", 6, 2);
      if (sinir) return res.status(429).json({ hata: sinir });
      const kisi = Math.min(20, Math.max(2, parseInt(b.kisi) || 6));
      const saat = [1, 2, 3].includes(+b.saat) ? +b.saat : 2;
      const OZEL = {
        "yılbaşı": "Yılbaşı sofrası: 1 meze ya da başlangıç, 1 gösterişli ana yemek (ör. fırında hindi ya da tavuk, etli bir fırın yemeği), 1 yan yemek ya da salata, 1 yılbaşına yakışan tatlı",
        "bayram": "Bayram sofrası: 1 çorba, 1 et yemeği, 1 pilav ya da börek, 1 şerbetli ya da sütlü geleneksel tatlı",
        "pazar kahvaltısı": "Pazar kahvaltısı sofrası: 1 sıcak yumurtalı yemek (menemen, sucuklu yumurta gibi), 1 hamur işi (pişi, gözleme, börek), 1 soğuk tabak ya da ezme, 1 tatlı ya da reçel/içecek",
        "doğum günü": "Doğum günü sofrası: 1 doğum günü pastası ya da kek, 2 tuzlu atıştırmalık (ör. mini sandviç, poğaça, börek), 1 alkolsüz içecek",
        "iftar": "İftar sofrası: 1 çorba, 1 ana yemek, 1 yan yemek (pilav, salata ya da zeytinyağlı), 1 hafif tatlı",
        "sevgililer günü": "Sevgililer Günü için iki kişilik romantik sofra havasında: 1 başlangıç, 1 özel ana yemek, 1 yan yemek ya da salata, 1 çikolatalı ya da çilekli tatlı",
        "anneler günü": "Anneler Günü sofrası (anneye sürpriz): 1 güzel kahvaltılık ya da başlangıç, 1 ana yemek, 1 yan yemek ya da salata, 1 sevimli tatlı; çocukların büyüklerle birlikte yapabileceği tarifler",
        "davet": "Misafir sofrası: 1 çorba ya da başlangıç, 1 ana yemek, 1 yan yemek (pilav, salata ya da zeytinyağlı), 1 tatlı"
      };
      const ozel = OZEL[b.ozel] ? b.ozel : "davet";
      const malz = temizListe(b.malzemeler);
      const prompt = `Sen misafir sofraları kurmayı çok iyi bilen bir Türk ev şefisin. ${kisi} kişilik bir misafir sofrası hazırla. Hazırlık için toplam ${saat === 3 ? "3 saat ya da daha fazla" : saat + " saat"} zaman var; tarifler bu sürede birlikte yetişebilsin.
Sofra 4 parçadan oluşsun, bu sırayla: ${OZEL[ozel]}. Birbirine yakışsınlar. Her tarife "bolum" alanında sofradaki yerini yaz (örn. "Çorba", "Ana yemek", "Tatlı").
${malz.length ? `Evdeki malzemeler: ${malz.join(", ")}. Bunları öncelikle kullan; gerekli diğer malzemeleri "eksik_malzemeler" listesine yaz.` : ""}
${tercihKurallari(b.tercih, { kisiSatiri: false })}
Bütün malzeme miktarlarını ${kisi} kişiye göre hesapla.
${TURK_MUTFAGI}
${KALITE}
Ayrıca ev sahibi için kısa bir hazırlık sırası öner (en fazla 5 madde: önce ne yapılmalı).
SADECE şu JSON nesnesini döndür:
{"plan": string listesi, "tarifler": [4 tarif, her biri ${TARIF_SEMASI} ve ek olarak "bolum": string]}
Hepsi Türkçe olsun.`;
      const sofra = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.8, maxTokens: 6000, timeout: 50000 }, { sure: 55000, dogrula: x => !!(x && Array.isArray(x.tarifler) && x.tarifler.length >= 3) });
      return res.status(200).json({ sofra: { plan: metinListesi(sofra.plan), tarifler: gecerliTarifler(sofra.tarifler), ozel } });
    }

    if (b.islem === "diyet") {
      const sinir = sinirKontrol(req, "menu", 6, 2);
      if (sinir) return res.status(429).json({ hata: sinir });
      const metin = (x, n = 120) => String(x ?? "").replace(/[\u0000-\u001f<>{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
      const yas = Math.round(Number(b.yas)) || 0;
      const genc = yas > 0 && yas < 18;
      const HEDEF = { ver: "kilo vermek", koru: "kilosunu korumak", saglikli: "daha sağlıklı beslenmek", al: "sağlıklı kilo almak" };
      let hedef = HEDEF[b.hedef] ? b.hedef : "saglikli";
      if (genc && (hedef === "ver" || hedef === "al")) hedef = "saglikli"; // 18 yaş altına kalori kısıtlaması yok
      const kalori = genc ? 0 : Math.min(3500, Math.max(hedef === "ver" ? 1500 : 1600, Math.round(Number(b.kalori) || 0)));
      const ara = Math.min(2, Math.max(0, Math.round(Number(b.ara) || 0)));
      const ogunler = ["Kahvaltı", ...(ara >= 1 ? ["Ara öğün"] : []), "Öğle", ...(ara >= 2 ? ["İkindi"] : []), "Akşam"];
      const prompt = `Sen deneyimli, gerçekçi ve sıcak bir diyetisyensin. Bir kişi için Pazartesiden Pazara 7 günlük beslenme programı hazırla.
Kişinin hedefi: ${HEDEF[hedef]}.
${genc ? `Bu kişi ${yas} yaşında, yani büyüme çağında. Kesinlikle kalori kısıtlaması YAPMA, aç bırakma, "diyet" kelimesini kullanma. Dengeli, büyümeyi destekleyen, protein, kalsiyum, sebze-meyve ve tam tahıl içeren, abur cubur yerine sağlıklı atıştırmalıklar öneren bir program yaz. Kalori sayısı yazma; "kalori" alanlarını 0 yap.` : `Günlük hedef yaklaşık ${kalori} kcal. Her öğünün yaklaşık kalorisini yaz; günün toplamı hedefe ±100 kcal yakın olsun. Çok düşük kalorili, şok ya da tek tip diyet önerme.`}
Her gün şu öğünler olsun: ${ogunler.join(", ")}.
${metin(b.sevdikleri) ? `Sevdiği yiyecekler: ${metin(b.sevdikleri)}. Bunlara sık yer ver.` : ""}
${metin(b.sevmedikleri) ? `Sevmediği / yemediği yiyecekler: ${metin(b.sevmedikleri)}. Bunları ASLA kullanma.` : ""}
${metin(b.alerji) ? `Alerjisi / hassasiyeti: ${metin(b.alerji)}. Bunları içeren hiçbir şey önerme.` : ""}
${tercihKurallari(b.tercih)}
Türk mutfağına uygun, evde kolayca yapılan, uygun fiyatlı yemekler seç. Porsiyonu ölçüyle yaz (örn. "2 yemek kaşığı bulgur pilavı", "1 kase mercimek çorbası"). Günler birbirini tekrar etmesin.
Ayrıca 4 kısa ve pratik ipucu (su, uyku, hareket, yavaş yemek gibi) ve hafta için alınacak temel malzemeler listesi (en fazla 20) yaz.
SADECE şu JSON nesnesini döndür:
{"gunler":[{"gun":"Pazartesi","ogunler":[{"ogun":"Kahvaltı","ad":yemeğin adı,"porsiyon":ölçülü kısa açıklama (en fazla 12 kelime),"kalori":sayı,"gorsel":fotoğraf aramak için İngilizce 3-5 kelime}]}],"ipuclari":[string],"alisveris":[string]}
Hepsi Türkçe olsun (gorsel hariç).`;
      const gunTemizle = g => ({ gun: metin(g.gun, 12), ogunler: g.ogunler.slice(0, 5).map(o => ({ ogun: metin(o.ogun, 20), ad: metin(o.ad, 70), porsiyon: metin(o.porsiyon, 140), kalori: genc ? 0 : Math.max(0, Math.round(Number(o.kalori) || 0)), gorsel: metin(o.gorsel, 60) })).filter(o => o.ad) });
      const listeTemizle = (x, n, u) => (Array.isArray(x) ? x : []).map(v => metin(v, u)).filter(Boolean).slice(0, n);
      if (b.akis) {
        const akisPrompt = prompt.replace(/SADECE şu JSON nesnesini döndür:\n\{"gunler":\[(.*)\],"ipuclari":\[string\],"alisveris":\[string\]\}/s,
          'SADECE bir JSON DİZİSİ döndür. Dizinin ilk 7 öğesi sırayla günler olsun, her biri şu biçimde: $1. Dizinin EN SON öğesi ayrı bir nesne olsun: {"ipuclari":[string],"alisveris":[string]}.');
        return akisGonder(res, { parts: [{ text: akisPrompt }], temperature: 0.8, maxTokens: 7000 }, {
          enFazla: 8,
          dogrula: n => !!(n && ((n.gun && Array.isArray(n.ogunler) && n.ogunler.length) || Array.isArray(n.ipuclari) || Array.isArray(n.alisveris))),
          satir: n => n.gun ? { gun: gunTemizle(n), bilgi: { genc, kalori, hedef } } : { ipuclari: listeTemizle(n.ipuclari, 5, 160), alisveris: listeTemizle(n.alisveris, 20, 40) }
        });
      }
      const plan = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.8, maxTokens: 7000 }, { dogrula: m => !!(m && Array.isArray(m.gunler) && m.gunler.length >= 5 && m.gunler.every(g => Array.isArray(g.ogunler) && g.ogunler.length)) });
      plan.gunler = plan.gunler.slice(0, 7).map(gunTemizle);
      plan.ipuclari = listeTemizle(plan.ipuclari, 5, 160);
      plan.alisveris = listeTemizle(plan.alisveris, 20, 40);
      plan.genc = genc; plan.kalori = kalori; plan.hedef = hedef;
      return res.status(200).json({ plan });
    }
    if (b.islem === "detay") {
      const sinir = sinirKontrol(req, "tarif", 30, 6);
      if (sinir) return res.status(429).json({ hata: sinir });
      const ad = String(b.ad || "").trim().slice(0, 80);
      if (!ad) return res.status(400).json({ hata: "Yemek adı eksik." });
      const malz = temizListe(b.malzemeler);
      const prompt = `Sen pratik bir Türk ev aşçısısın. "${ad}" yemeğinin ev usulü tarifini yaz.
${malz.length ? `Evdeki malzemeler: ${malz.join(", ")}. Bu listede olmayan gerekli malzemeleri "eksik_malzemeler" listesine yaz.` : ""}
${tercihKurallari(b.tercih)}
SADECE tek bir JSON nesnesi döndür:
${TARIF_SEMASI}
Hepsi Türkçe olsun.`;
      const tarif = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.6, maxTokens: 2048 }, { dogrula: t => { const x = Array.isArray(t) ? t[0] : t; return !!(x && x.ad && Array.isArray(x.adimlar) && x.adimlar.length); } });
      return res.status(200).json({ tarif: Array.isArray(tarif) ? tarif[0] : tarif });
    }

    if (b.islem === "paylas") {
      if (!depoHazir()) return res.status(503).json({ hata: "Kısa link şu an kullanılamıyor." });
      const sinir = sinirKontrol(req, "paylas", 30, 6);
      if (sinir) return res.status(429).json({ hata: sinir });
      const t = paylasimTarifi(b.tarif);
      if (!t) return res.status(400).json({ hata: "Tarif geçersiz." });
      const id = crypto.randomBytes(6).toString("base64url");
      await yaz("dnv:tarif:" + id, t, PAYLAS_SURE);
      return res.status(200).json({ id });
    }

    if (b.islem === "asistan") {
      const sinir = sinirKontrol(req, "sef", 40, 8);
      if (sinir) return res.status(429).json({ hata: sinir });
      const mesaj = String(b.mesaj || "").trim().slice(0, 400);
      if (!mesaj) return res.status(400).json({ hata: "Bir şey yaz." });
      const dolap = temizListe(b.dolap, 40, 60);
      const gecmis = (Array.isArray(b.gecmis) ? b.gecmis : []).slice(-8)
        .map(m => `${m.kim === "sef" ? "Asistan" : "Kullanıcı"}: ${String(m.metin || "").slice(0, 500)}`).join("\n");
      const prompt = `Sen "Dolapta Ne Var?" uygulamasının sıcakkanlı ve pratik mutfak asistanısın. Türkçe konuşursun.
Kullanıcının dolabındakiler (miktar ve son kullanma bilgisiyle): ${dolap.length ? dolap.join("; ") : "henüz bir şey eklenmemiş"}.
${tercihKurallari(b.tercih)}
${gecmis ? "Önceki konuşma:\n" + gecmis : ""}
Kullanıcının mesajı: ${mesaj}
Kurallar:
- Dolaptaki GERÇEK malzemeleri dikkate al; dolapta olmayan bir şeyi varmış gibi söyleme. Eksik olanı açıkça "almanız gerekir" diye belirt.
- Son kullanma tarihi yaklaşanları öne çıkar.
- Kısa, net ve uygulanabilir cevap ver (en fazla 5-6 cümle). Başlık ya da madde işareti kullanma, düz metin yaz.
- Yemek önerirken sadece gerçek, bilinen tarifler öner; tuhaf karışımlar uydurma.
- Yemekle, mutfakla ya da alışverişle ilgisiz sorularda nazikçe konuya dön. Alkollü içecek önerme.
- Cevabında somut yemek ya da içecek önerdiysen (en fazla 3), bunları "oneriler" listesine de koy; önermediysen boş liste.
SADECE şu JSON nesnesini döndür:
{"cevap": string, "oneriler": [{"ad": string, "emoji": tek emoji, "kisa": en fazla 8 kelimelik tanım, "gorsel": fotoğraf aramak için İngilizce kısa ifade}]}`;
      const sonuc = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.6, maxTokens: 1200, timeout: 30000 }, { sure: 45000, dogrula: x => !!(x && typeof x.cevap === "string" && x.cevap.trim()) });
      return res.status(200).json({ cevap: sonuc.cevap.trim(), oneriler: (Array.isArray(sonuc.oneriler) ? sonuc.oneriler : []).filter(o => o && o.ad).slice(0, 3) });
    }

    if (b.islem === "neyesem") {
      const sinir = sinirKontrol(req, "tarif", 30, 6);
      if (sinir) return res.status(429).json({ hata: sinir });
      const ham = parseInt(b.saat);
      const saat = Math.min(23, Math.max(0, Number.isFinite(ham) ? ham : 12));
      const ogun = saat < 5 || saat >= 21 ? "hafif bir gece atıştırmalığı ya da tatlı" : saat < 11 ? "kahvaltı" : saat < 16 ? "öğle yemeği" : "akşam yemeği";
      const dolap = temizListe(b.dolap, 40, 60);
      const acil = temizListe(b.oncelikli, 10);
      const haric = temizListe(b.haric, 15, 60);
      const prompt = `Sen deneyimli ve pratik bir Türk ev aşçısısın. Kullanıcı "Bugün ne yesem?" diye soruyor; saat ${saat}:00, yani ${ogun} zamanı.
Dolabındakiler: ${dolap.length ? dolap.join("; ") : "bilinmiyor (evde bulunan temel malzemelerle yapılabilecek bir şey öner)"}.
${acil.length ? `Son kullanma tarihi yaklaşanlar: ${acil.join(", ")}. Uygunsa bunları kullan.` : ""}
${haric.length ? `Bunları önerdin, FARKLI bir şey öner: ${haric.join(", ")}.` : ""}
${tercihKurallari(b.tercih)}
${zevkNotu(b.begen, b.begenme)}
${TURK_MUTFAGI}
${KALITE}
Tek bir tarif öner: ${ogun} için uygun, dolaptakilerle yapılabilen ya da en az eksikle yapılabilen, herkesin sevdiği bir yemek. "aciklama" alanında neden bunu önerdiğini tek cümleyle söyle (ör. "Dolabında yumurta ve domates var, 15 dakikada hazır.").
SADECE tek bir JSON nesnesi döndür:
${TARIF_SEMASI}
Hepsi Türkçe olsun.`;
      const tarif = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.9, maxTokens: 2048 }, { dogrula: t => { const x = Array.isArray(t) ? t[0] : t; return !!(x && x.ad && Array.isArray(x.adimlar) && x.adimlar.length); } });
      return res.status(200).json({ tarif: Array.isArray(tarif) ? tarif[0] : tarif });
    }

    if (b.islem === "parti") {
      const sinir = sinirKontrol(req, "menu", 6, 2);
      if (sinir) return res.status(429).json({ hata: sinir });
      const kisi = Math.min(40, Math.max(4, parseInt(b.kisi) || 10));
      const TEMALAR = { "doğum günü": "doğum günü partisi (renkli, eğlenceli, çocuklar da içebilir)", "film gecesi": "film gecesi (sıcak ya da soğuk, atıştırmalıkla giden)", "yaz partisi": "yaz partisi (buz gibi, ferahlatıcı, meyveli)", "kış akşamı": "kış akşamı (sıcak, baharatlı, içi ısıtan)" };
      const tema = TEMALAR[b.tema] ? b.tema : "yaz partisi";
      const dolap = temizListe(b.dolap, 40, 60);
      const prompt = `Sen kalabalıklar için içecek hazırlayan deneyimli bir barista ve parti hazırlık uzmanısın. ${kisi} kişilik bir ${TEMALAR[tema]} için ALKOLSÜZ içecekler hazırla.
${dolap.length ? `Evdekiler: ${dolap.join("; ")}. Uygun olanları kullan.` : ""}
${tercihKurallari(b.tercih, { kisiSatiri: false })}
3 farklı içecek öner (biri mutlaka çok kolay olsun). Her biri büyük sürahi, kase ya da termosta toplu hazırlanacak şekilde olsun; malzeme miktarlarını ${kisi} kişiye göre hesapla ve "malzemeler" listesinde toplam miktarı ver (litre, kg, adet).
Adımlarda kaç saat önceden hazırlanabileceğini, nasıl saklanacağını ve servis edileceğini anlat. Sadece bilinen, sevilen içecekler öner; tuhaf karışımlar uydurma. Alkol, enerji içeceği ya da kafeinli içecekleri çocukların da olabileceğini düşünerek önerme.
Ayrıca toplam buz miktarını, bardak sayısını ve hazırlık sırasını içeren kısa ipuçları ver (en fazla 5 madde) ve gerekli alışveriş listesini çıkar.
Her içecekte "ogun" alanı "İçecek" olsun.
SADECE şu JSON nesnesini döndür:
{"ipuclari": string listesi, "alisveris": string listesi, "tarifler": [3 tarif, her biri ${TARIF_SEMASI}]}
Hepsi Türkçe olsun.`;
      const parti = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.8, maxTokens: 5000, timeout: 50000 }, { sure: 55000, dogrula: x => !!(x && Array.isArray(x.tarifler) && x.tarifler.length >= 2) });
      return res.status(200).json({ parti: { ipuclari: metinListesi(parti.ipuclari), alisveris: metinListesi(parti.alisveris), tarifler: gecerliTarifler(parti.tarifler), kisi, tema } });
    }

    return res.status(400).json({ hata: "Geçersiz işlem." });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

export default dilIle(handler);
