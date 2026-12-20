// Fotoğraftaki yiyecek malzemelerini tanır.
// POST { resim: "data:image/jpeg;base64,..." }  →  { malzemeler: ["yumurta", "domates", ...] }
// POST { tur: "fis", resim }  →  { urunler: [{ ad: "süt", sayi: 1, birim: "litre", gun: 5 }, ...] }  (market fişindeki yiyecekler)
// POST { tur: "barkod", barkod: "869..." } ya da { tur: "barkod", resim }  →  { malzeme: "süt", urun: "Marka Yarım Yağlı Süt 1 L", barkod }
import { sinirKontrol } from "./_limit.js";
import { geminiGuvenli as gemini, hataCevabi , dilIle } from "./_gemini.js";

async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ hata: "Sadece POST isteği kabul edilir." });
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ hata: "Sunucuda GEMINI_API_KEY ayarlanmamış." });

  const sinir = sinirKontrol(req, "foto", 15, 4);
  if (sinir) return res.status(429).json({ hata: sinir });
  if (req.body?.tur === "barkod") return barkodIsle(req, res);
  if (req.body?.tur === "fis") return fisIsle(req, res);

  const m = String(req.body?.resim || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ hata: "Fotoğraf okunamadı, tekrar dene." });
  if (m[2].length > 3_500_000) return res.status(413).json({ hata: "Fotoğraf çok büyük." });

  const prompt = `Bu fotoğraf bir buzdolabı, dolap ya da mutfak tezgâhı. Fotoğrafta açıkça görünen YİYECEK malzemelerini listele.
Kurallar: sadece emin olduklarını yaz; marka adı yazma; genel Türkçe adı küçük harfle yaz (örn. "yumurta", "domates", "süt", "kaşar peyniri", "tavuk"); en fazla 20 tane.
Yiyecek yoksa boş dizi döndür. SADECE JSON dizisi döndür, örn: ["yumurta","süt"]`;

  try {
    const liste = await gemini({
      parts: [{ inline_data: { mime_type: m[1], data: m[2] } }, { text: prompt }],
      temperature: 0.2, maxTokens: 1024, timeout: 45000
    });
    const malzemeler = [...new Set((Array.isArray(liste) ? liste : [])
      .map(x => String(x).trim().toLocaleLowerCase("tr").slice(0, 40)).filter(Boolean))].slice(0, 20);
    return res.status(200).json({ malzemeler });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

// Open Food Facts: ücretsiz, açık ürün veritabanı (https://world.openfoodfacts.org)
async function urunBul(barkod) {
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${barkod}.json?fields=product_name,product_name_tr,generic_name_tr,generic_name,brands,quantity`, {
      headers: { "User-Agent": "DolaptaNeVar/1.0 (recipe app)" }, signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) return null;
    const d = await r.json();
    if (d.status !== 1 || !d.product) return null;
    const p = d.product;
    const ad = p.product_name_tr || p.product_name || p.generic_name_tr || p.generic_name || "";
    return ad ? [p.brands && !ad.toLowerCase().includes(String(p.brands).split(",")[0].toLowerCase()) ? String(p.brands).split(",")[0] : "", ad, p.quantity || ""].filter(Boolean).join(" ").slice(0, 120) : null;
  } catch { return null; }
}

async function barkodIsle(req, res) {
  try {
    let barkod = String(req.body?.barkod || "").replace(/\D/g, "");
    let tahmin = "";
    if (!barkod) {
      const m = String(req.body?.resim || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (!m) return res.status(400).json({ hata: "Fotoğraf okunamadı, tekrar dene." });
      if (m[2].length > 3_500_000) return res.status(413).json({ hata: "Fotoğraf çok büyük." });
      const oku = await gemini({
        parts: [{ inline_data: { mime_type: m[1], data: m[2] } }, { text: `Bu fotoğrafta bir gıda ürünü ve barkodu var.
1) Barkodun altındaki rakamları oku (8, 12 ya da 13 hane). Okuyamıyorsan "".
2) Ürünün ne olduğunu tahmin et: yemek tarifinde kullanılacak genel Türkçe adı, küçük harfle, marka olmadan (örn. "süt", "yoğurt", "makarna", "domates salçası"). Bilmiyorsan "".
SADECE JSON döndür: {"barkod": string, "malzeme": string}` }],
        temperature: 0.1, maxTokens: 200, timeout: 30000
      });
      barkod = String(oku?.barkod || "").replace(/\D/g, "");
      tahmin = String(oku?.malzeme || "").trim().toLocaleLowerCase("tr").slice(0, 40);
    }
    if (barkod && !/^\d{8}$|^\d{12,13}$/.test(barkod)) barkod = "";
    const urun = barkod ? await urunBul(barkod) : null;
    if (!urun) return res.status(200).json({ malzeme: tahmin, urun: "", barkod });
    const genel = await gemini({
      parts: [{ text: `Bir market ürününün adı: "${urun}". Bu ürünün yemek tarifinde kullanılacak genel Türkçe malzeme adı nedir? Küçük harfle, marka ve gramaj olmadan, 1-3 kelime (örn. "süt", "kaşar peyniri", "spagetti makarna", "domates salçası"). SADECE JSON: {"malzeme": string}` }],
      temperature: 0.1, maxTokens: 100, timeout: 20000
    });
    const malzeme = String(genel?.malzeme || tahmin || "").trim().toLocaleLowerCase("tr").slice(0, 40);
    return res.status(200).json({ malzeme, urun, barkod });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

// Market fişi: yiyecekleri genel adıyla, miktarı ve evde ortalama kaç gün dayandığıyla çıkarır
const BIRIMLER = ["adet", "gram", "kg", "ml", "litre", "paket"];
async function fisIsle(req, res) {
  const m = String(req.body?.resim || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ hata: "Fiş fotoğrafı okunamadı, tekrar dene." });
  if (m[2].length > 3_500_000) return res.status(413).json({ hata: "Fotoğraf çok büyük." });
  const prompt = `Bu fotoğraf Türkiye'de bir market fişi (A101, BİM, Migros, ŞOK, CarrefourSA gibi). Fişteki ürün satırlarını oku.
Sadece YİYECEK ve İÇECEK ürünlerini al. Deterjan, şampuan, peçete, poşet, pil gibi yiyecek olmayanları; toplam, KDV, indirim, kart satırlarını ATLA.
Her ürün için:
- "ad": markasız, genel Türkçe adı, küçük harfle (örn. "SEK YARIM YAĞLI SÜT 1L" → "süt", "PINAR BEYAZ PEYNİR 500G" → "beyaz peynir", "DOMATES KG" → "domates", "ÜLKER ÇİKOLATALI GOFRET" → "gofret").
- "sayi" ve "birim": fişte yazan miktar (birim şunlardan biri: ${BIRIMLER.join(", ")}). Örn. 1L → 1 litre, 500G → 500 gram, 1,250 KG → 1.25 kg, 2 adet satın alındıysa 2 adet. Bilinmiyorsa sayi 1, birim "adet".
- "gun": bu ürün evde (gerekiyorsa buzdolabında) açılmadan ortalama kaç gün dayanır (taze süt 5, yoğurt 10, beyaz peynir 30, kaşar 30, yumurta 21, tavuk 2, kıyma 2, ekmek 3, domates 6, muz 5, makarna 365, pirinç 365, salça 180, bal 365 gibi).
Aynı ürün birden fazla satırdaysa birleştir. En fazla 40 ürün. Okunamayan satırları tahmin etme.
SADECE JSON dizisi döndür, örn: [{"ad":"süt","sayi":1,"birim":"litre","gun":5}]. Fiş değilse ya da okunamıyorsa boş dizi döndür.`;
  try {
    const liste = await gemini({
      parts: [{ inline_data: { mime_type: m[1], data: m[2] } }, { text: prompt }],
      temperature: 0.1, maxTokens: 3072, timeout: 50000
    }, { dogrula: x => Array.isArray(x) });
    const gorulen = new Set();
    const urunler = (Array.isArray(liste) ? liste : []).map(x => {
      const ad = String(x?.ad ?? "").trim().toLocaleLowerCase("tr").replace(/\s+/g, " ").slice(0, 40);
      if (!ad || gorulen.has(ad)) return null;
      gorulen.add(ad);
      const sayi = Number(String(x?.sayi ?? "").replace(",", "."));
      const birim = BIRIMLER.includes(x?.birim) ? x.birim : "adet";
      const gun = Math.round(Number(x?.gun));
      return { ad, sayi: sayi > 0 && sayi < 10000 ? Math.round(sayi * 100) / 100 : 1, birim, gun: gun > 0 && gun <= 1095 ? gun : null };
    }).filter(Boolean).slice(0, 40);
    return res.status(200).json({ urunler });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

export default dilIle(handler);
