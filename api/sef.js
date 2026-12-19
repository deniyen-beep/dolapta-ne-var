// Şef servisi: tarif hakkında soru, tarifi değiştirme, haftalık menü, menüden tam tarif
// POST { islem: "sor" | "degistir" | "menu" | "menuYemek" | "detay" | "sofra" | "asistan" | "neyesem" | "parti", ... }
// GET  ?islem=gunun  → günün tarifi (herkese aynı, gün boyu önbellekte)
// GET  ?islem=tarif&id=ab12cd34  → paylaşılan tarif (POST islem "paylas" ile kaydedilir)
// GET  ?islem=foto&q=rice+pudding  → gerçek yemek fotoğrafı: Unsplash (UNSPLASH_ACCESS_KEY) ya da Pexels (PEXELS_API_KEY)
import { sinirKontrol } from "./_limit.js";
import { oku, yaz, depoHazir } from "./_depo.js";
import crypto from "node:crypto";
import { geminiGuvenli, hataCevabi, tercihKurallari, temizListe, TARIF_SEMASI, TURK_MUTFAGI, KALITE, zevkNotu } from "./_gemini.js";

const DEGISIKLIK = {
  "kolay": "daha kolay ve daha az adımlı yap",
  "saglikli": "daha sağlıklı yap (daha az yağ, şeker ve tuz; kızartma yerine fırın/haşlama)",
  "firinsiz": "fırın kullanmadan yap (tava, tencere ya da pişirmesiz)",
  "hizli": "toplam süreyi olabildiğince kısalt",
  "vejetaryen": "vejetaryen yap (et, tavuk, balık yerine uygun alternatifler)"
};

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
  const r = await fetch(`https://api.unsplash.com/search/photos?per_page=1&orientation=landscape&content_filter=high&query=${encodeURIComponent(q + " food")}`, {
    headers: { Authorization: `Client-ID ${key}`, "Accept-Version": "v1" }, signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) { console.error("Unsplash hatası:", r.status); return { hata: true }; }
  const p = (await r.json())?.results?.[0];
  if (!p) return null;
  return { url: p.urls.regular, kucuk: p.urls.small, kredi: p.user?.name || "Unsplash", link: `${p.user?.links?.html || "https://unsplash.com"}?${UTM}`, kaynak: "Unsplash", kaynakLink: `https://unsplash.com/?${UTM}`, renk: p.color };
}

async function yemekFotosu(req, res) {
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
      let f = null;
      for (const d of denemeler.slice(0, 3)) { f = await unsplashFotosu(d, uKey); if (f) break; }
      if (f && f.hata) { res.setHeader("Cache-Control", "no-store"); return res.status(200).json({ url: null, gecici: true }); }
      // Aynı yemek için bir hafta tekrar sorma (Unsplash'in saatlik sınırını korur)
      res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800");
      return res.status(200).json(f || { url: null });
    } catch (e) { console.error(e); res.setHeader("Cache-Control", "no-store"); return res.status(200).json({ url: null, gecici: true }); }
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
    malzemeler: temizListe(t.malzemeler, 30, 120), eksik_malzemeler: [], adimlar: (t.adimlar || []).slice(0, 15).map(a => kisa(a, 400)).filter(Boolean), foto
  };
}

export default async function handler(req, res) {
  if (req.method === "GET" && req.query?.islem === "foto") return yemekFotosu(req, res);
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
