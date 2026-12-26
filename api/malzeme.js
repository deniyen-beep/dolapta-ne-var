// Fotoğraftaki yiyecek malzemelerini tanır.
// POST { resim: "data:image/jpeg;base64,..." }  →  { malzemeler: ["yumurta", "domates", ...] }
// POST { tur: "fis", resim }  →  { urunler: [{ ad: "süt", sayi: 1, birim: "litre", gun: 5 }, ...] }  (market fişindeki yiyecekler)
// POST { tur: "icindekiler", resim }  →  { urun, puan, ozet, maddeler: [{ ad, durum: "iyi"|"dikkat"|"kotu", neden }], alerjenler: [] }
// POST { tur: "saglik", barkod | resim }  →  ürün puanı (10 üzerinden), besin değerleri, katkılar  (Open Food Facts + basit puanlama)
// POST { tur: "alternatif", urun, kategori }  →  { tarifler: [...] }  evde yapılabilecek daha sağlıklı 2 tarif
// POST { tur: "barkod", barkod: "869..." } ya da { tur: "barkod", resim }  →  { malzeme: "süt", urun: "Marka Yarım Yağlı Süt 1 L", barkod }
import { sinirKontrol } from "./_limit.js";
import { geminiGuvenli as gemini, hataCevabi , dilIle, TARIF_SEMASI } from "./_gemini.js";

async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ hata: "Sadece POST isteği kabul edilir." });
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ hata: "Sunucuda GEMINI_API_KEY ayarlanmamış." });

  const sinir = sinirKontrol(req, "foto", 15, 4);
  if (sinir) return res.status(429).json({ hata: sinir });
  if (req.body?.tur === "barkod") return barkodIsle(req, res);
  if (req.body?.tur === "saglik") return saglikIsle(req, res);
  if (req.body?.tur === "alternatif") return alternatifIsle(req, res);
  if (req.body?.tur === "fis") return fisIsle(req, res);
  if (req.body?.tur === "icindekiler") return icindekilerIsle(req, res);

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

// Ürün etiketindeki "İçindekiler" yazısını okuyup sade, kısa bir sağlık özeti çıkarır
async function icindekilerIsle(req, res) {
  const m = String(req.body?.resim || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ hata: "Fotoğraf okunamadı, tekrar dene." });
  if (m[2].length > 3_500_000) return res.status(413).json({ hata: "Fotoğraf çok büyük." });
  const prompt = `Bu fotoğraf bir gıda ürününün paketindeki "İçindekiler" (ingredients) yazısı. Yazıyı dikkatle oku.
Sonra sıradan bir insanın uzun listeyi okumasına gerek kalmadan anlayacağı KISA bir değerlendirme yap.
Kurallar:
- "urun": paketten anlaşılıyorsa ürünün genel adı (markasız, örn. "çikolatalı gofret"), anlaşılmıyorsa "".
- "maddeler": listedeki en önemli EN FAZLA 15 madde. Önce sağlıksız olanlar ("kotu"), sonra dikkat edilmesi gerekenler ("dikkat"), en son iyi olanlar ("iyi").
  Su, tuz gibi önemsiz olanları sadece miktarı önemliyse yaz. E-kodlarını adıyla birlikte yaz (örn. "E621 (monosodyum glutamat)").
  Her biri için "ad" (kısa) ve "neden": en fazla 12 kelimelik, basit, korkutmayan ama dürüst bir açıklama.
  "kotu": şeker şurubu/glikoz-fruktoz şurubu, palm yağı, kısmen hidrojene yağ, trans yağ, fazla şeker, yapay tatlandırıcı ve tartışmalı katkılar gibi.
  "dikkat": fazla tuz, aroma vericiler, renklendiriciler, koruyucular, emülgatörler gibi az tüketilmesi iyi olanlar.
  "iyi": tam tahıl, süt, yumurta, sebze, meyve, kuruyemiş, lif gibi besleyici olanlar.
- "puan": 1 (çok sağlıksız) ile 10 (çok sağlıklı) arası tam sayı.
- "ozet": tek cümle, en fazla 20 kelime (örn. "Ara sıra yenebilir; şekeri ve palm yağı yüksek.").
- "alerjenler": listede geçen alerjenler (gluten, süt, yumurta, fındık, yer fıstığı, soya, susam, balık gibi), yoksa boş dizi.
Tıbbi teşhis koyma, uydurma bilgi yazma. Yazı okunmuyorsa ya da içindekiler listesi değilse {"okunamadi": true} döndür.
SADECE JSON nesnesi döndür: {"urun":"","puan":5,"ozet":"","maddeler":[{"ad":"","durum":"kotu","neden":""}],"alerjenler":[]}`;
  try {
    const d = await gemini({
      parts: [{ inline_data: { mime_type: m[1], data: m[2] } }, { text: prompt }],
      temperature: 0.2, maxTokens: 3072, timeout: 50000
    }, { dogrula: x => x && typeof x === "object" && !Array.isArray(x) });
    if (!d || d.okunamadi) return res.status(200).json({ okunamadi: true });
    const DURUM = ["kotu", "dikkat", "iyi"];
    const kisa = (x, n) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, n);
    const maddeler = (Array.isArray(d.maddeler) ? d.maddeler : []).map(x => ({
      ad: kisa(x?.ad, 60), durum: DURUM.includes(x?.durum) ? x.durum : "dikkat", neden: kisa(x?.neden, 140)
    })).filter(x => x.ad).sort((a, b) => DURUM.indexOf(a.durum) - DURUM.indexOf(b.durum)).slice(0, 15);
    if (!maddeler.length) return res.status(200).json({ okunamadi: true });
    const puan = Math.min(10, Math.max(1, Math.round(Number(d.puan)) || 5));
    const alerjenler = [...new Set((Array.isArray(d.alerjenler) ? d.alerjenler : []).map(x => kisa(x, 30)).filter(Boolean))].slice(0, 10);
    return res.status(200).json({ urun: kisa(d.urun, 60), puan, ozet: kisa(d.ozet, 200), maddeler, alerjenler });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

// --- Ürün sağlık puanı ---
// Puan, ürünün 100 gramındaki besin değerlerinden hesaplanır (Nutri-Score varsa o temel alınır).
const SINIR = { // 100 g başına: [az, çok]  (İngiltere gıda trafik ışığı ölçüleri)
  seker: [5, 22.5], yag: [3, 17.5], doymus: [1.5, 5], tuz: [0.3, 1.5]
};
const ICECEK_SINIR = { seker: [2.5, 11.25], yag: [1.5, 8.75], doymus: [0.75, 2.5], tuz: [0.3, 0.75] };
const sayiAl = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : null; };
function seviye(deger, [az, cok]) { return deger == null ? null : deger <= az ? "az" : deger > cok ? "cok" : "orta"; }
function puanHesapla(p, b, icecek) {
  const ns = String(p.nutriscore_grade || "").toLowerCase();
  let puan;
  if ("abcde".includes(ns) && ns) puan = { a: 9, b: 7, c: 5, d: 3, e: 1 }[ns];
  else {
    if ([b.seker, b.yag, b.tuz].every(x => x == null)) return null;
    const s = icecek ? ICECEK_SINIR : SINIR;
    let p0 = 8;
    for (const k of ["seker", "doymus", "tuz", "yag"]) { const sv = seviye(b[k], s[k]); if (sv === "cok") p0 -= k === "yag" ? 1.5 : 2; else if (sv === "orta") p0 -= k === "yag" ? 0.5 : 1; }
    if (b.lif >= 3) p0 += 1; if (b.protein >= 8) p0 += 0.5;
    if (b.kalori > 450) p0 -= 1;
    puan = p0;
  }
  if (Number(p.nova_group) === 4) puan -= 1;             // çok işlenmiş
  const riskli = (p.additives_tags || []).filter(t => /e1[0-9]{2}|e2[0-5][0-9]|e3[2-3][0-9]|e62[0-9]|e95[0-9]|e171/.test(t)).length;
  if (riskli >= 3) puan -= 1;
  return Math.min(10, Math.max(1, Math.round(puan)));
}
async function urunDetay(barkod) {
  try {
    const alan = "product_name,product_name_tr,generic_name_tr,brands,quantity,product_quantity,image_front_small_url,image_front_url,nutriments,nutriscore_grade,nova_group,additives_tags,allergens_tags,categories_tags,ingredients_text_tr,ingredients_text";
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${barkod}.json?fields=${alan}`, { headers: { "User-Agent": "DolaptaNeVar/1.0 (recipe app)" }, signal: AbortSignal.timeout(9000) });
    if (!r.ok) return null;
    const d = await r.json();
    return d.status === 1 && d.product ? d.product : null;
  } catch { return null; }
}
const ETIKET_TR = { "en:gluten": "gluten", "en:milk": "süt", "en:eggs": "yumurta", "en:nuts": "kabuklu yemiş", "en:peanuts": "yer fıstığı", "en:soybeans": "soya", "en:sesame-seeds": "susam", "en:fish": "balık", "en:crustaceans": "kabuklu deniz ürünü", "en:mustard": "hardal", "en:celery": "kereviz", "en:sulphur-dioxide-and-sulphites": "sülfit" };
async function saglikIsle(req, res) {
  try {
    let barkod = String(req.body?.barkod || "").replace(/\D/g, "");
    if (!barkod) {
      const m = String(req.body?.resim || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (!m) return res.status(400).json({ hata: "Fotoğraf okunamadı, tekrar dene." });
      if (m[2].length > 3_500_000) return res.status(413).json({ hata: "Fotoğraf çok büyük." });
      const oku = await gemini({ parts: [{ inline_data: { mime_type: m[1], data: m[2] } }, { text: `Bu fotoğrafta bir barkod var. Barkodun altındaki rakamları oku (8, 12 ya da 13 hane). Okuyamıyorsan "". Ayrıca ürünün ne olduğunu (markasız, genel Türkçe adı) tahmin et, bilmiyorsan "". SADECE JSON: {"barkod": string, "urun": string}` }], temperature: 0.1, maxTokens: 200, timeout: 30000 });
      barkod = String(oku?.barkod || "").replace(/\D/g, "");
      if (!/^\d{8}$|^\d{12,13}$/.test(barkod)) return res.status(200).json({ bulunamadi: true, okunamadi: true, tahmin: String(oku?.urun || "").slice(0, 60) });
    }
    if (!/^\d{8}$|^\d{12,13}$/.test(barkod)) return res.status(200).json({ bulunamadi: true, okunamadi: true });
    const p = await urunDetay(barkod);
    if (!p) return res.status(200).json({ bulunamadi: true, barkod });
    const n = p.nutriments || {};
    const b = { kalori: sayiAl(n["energy-kcal_100g"]), seker: sayiAl(n.sugars_100g), yag: sayiAl(n.fat_100g), doymus: sayiAl(n["saturated-fat_100g"]), tuz: sayiAl(n.salt_100g), lif: sayiAl(n.fiber_100g), protein: sayiAl(n.proteins_100g) };
    const kategori = (p.categories_tags || []).join(" ");
    const icecek = /beverages|drinks|juices|sodas|milks?\b/.test(kategori);
    const puan = puanHesapla(p, b, icecek);
    const s = icecek ? ICECEK_SINIR : SINIR;
    const seviyeler = { seker: seviye(b.seker, s.seker), yag: seviye(b.yag, s.yag), doymus: seviye(b.doymus, s.doymus), tuz: seviye(b.tuz, s.tuz) };
    const ad = String(p.product_name_tr || p.product_name || p.generic_name_tr || "").trim().slice(0, 80);
    const marka = String(p.brands || "").split(",")[0].trim().slice(0, 40);
    const gram = Number(p.product_quantity) > 0 && Number(p.product_quantity) < 5000 ? Math.round(Number(p.product_quantity)) : null;
    const katki = (p.additives_tags || []).map(t => t.replace(/^en:/, "").toUpperCase()).slice(0, 20);
    const alerjen = (p.allergens_tags || []).map(t => ETIKET_TR[t] || t.replace(/^[a-z]{2}:/, "")).slice(0, 10);
    return res.status(200).json({
      barkod, urun: ad, marka, gram, foto: p.image_front_small_url || p.image_front_url || "", puan, icecek,
      besin: b, seviye: seviyeler, nova: Number(p.nova_group) || null, nutriscore: String(p.nutriscore_grade || "").toLowerCase().replace(/[^a-e]/g, "") || null,
      katki, alerjen, kategori: (p.categories_tags || []).slice(-3).map(t => t.replace(/^[a-z]{2}:/, "")).join(", ").slice(0, 120)
    });
  } catch (e) {
    return hataCevabi(res, e);
  }
}
async function alternatifIsle(req, res) {
  const urun = String(req.body?.urun || "").replace(/[\u0000-\u001f<>{}"`]/g, " ").trim().slice(0, 80);
  if (!urun) return res.status(400).json({ hata: "Ürün adı yok." });
  const kategori = String(req.body?.kategori || "").replace(/[\u0000-\u001f<>{}"`]/g, " ").trim().slice(0, 120);
  const sorun = String(req.body?.sorun || "").replace(/[\u0000-\u001f<>{}"`]/g, " ").trim().slice(0, 120);
  const prompt = `Kullanıcı markette şu hazır ürünü aldı ya da almak istiyor: "${urun}"${kategori ? ` (kategori: ${kategori})` : ""}.${sorun ? ` Bu üründe şunlar fazla: ${sorun}.` : ""}
Bunun yerine EVDE kolayca yapabileceği, aynı isteği karşılayan (aynı tatta ya da aynı işi gören) ama DAHA SAĞLIKLI 2 tarif öner.
Örnek: çikolatalı gofret → yulaflı kakaolu bar ve hurmalı enerji topu; hazır meyveli yoğurt → ev yoğurdu ve taze meyve; cips → fırında baharatlı nohut ya da fırın patates cipsi; kola → ev yapımı soda limonata.
Kurallar: az şeker (gerekirse bal, hurma ya da muz ile tatlandır), az tuz, palm yağı ve katkı maddesi yok, markette kolay bulunan malzemeler, çocuk da yapabilsin, en fazla 30 dakika.
"aciklama" alanında bu tarifin hazır üründen neden daha sağlıklı olduğunu tek cümleyle söyle.
SADECE geçerli bir JSON dizisi döndür. Her öğe şu alanlara sahip olsun:
${TARIF_SEMASI}
Hepsi Türkçe olsun.`;
  try {
    const liste = await gemini({ parts: [{ text: prompt }], temperature: 0.8, maxTokens: 4000, timeout: 45000 }, { dogrula: x => Array.isArray(x) && x.some(t => t && t.ad && Array.isArray(t.adimlar)) });
    return res.status(200).json({ tarifler: liste.filter(t => t && t.ad && Array.isArray(t.adimlar)).slice(0, 3) });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

export default dilIle(handler);
