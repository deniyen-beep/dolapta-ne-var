// Ortak Gemini yardımcıları (tarif, şef, malzeme servisleri kullanır)
import { AsyncLocalStorage } from "node:async_hooks";
// İsteğin dili: uygulama İngilizceyse ("dil": "en") yapay zekâ bütün yazıları İngilizce yazar
const dilBaglam = new AsyncLocalStorage();
export const dilIle = (handler) => (req, res) => dilBaglam.run((req.body && req.body.dil) === "en" || (req.query && req.query.dil) === "en" ? "en" : "tr", () => handler(req, res));
const EN_NOTU = `LANGUAGE OVERRIDE: The user uses the app in ENGLISH. Write every human-readable text value (recipe names, descriptions, ingredient lines with quantities, steps, tips, answers, menu and shopping items, ingredient names) in natural, friendly English. This overrides any earlier instruction to write in Turkish. Keep all JSON keys exactly as specified. Keep these fixed values in Turkish exactly as listed in the schema because the app reads them: "tur" ("tatlı"/"tuzlu"), "ogun" ("Kahvaltı"|"Öğle Yemeği"|"Akşam Yemeği"|"Atıştırmalık"|"Tatlı"|"İçecek"), "zorluk" ("Kolay"|"Orta"|"Zor"). Write "mutfak" in English (e.g. "Turkish cuisine", "Italian cuisine") and "yore" in English or "". Use metric units with common kitchen measures (cups, tablespoons).`;
export class Hata extends Error {
  constructor(status, mesaj) { super(mesaj); this.status = status; }
}

export const TARIF_SEMASI = `{"ad": string, "emoji": tek bir yemek emojisi, "gorsel": yemeğin fotoğrafını bulmak için İngilizce arama ifadesi (3-6 kelime): yemeğin İngilizcedeki bilinen adı + fotoğrafta görünen en belirgin şey (renk, üstündeki, kabı); Türkçe ad ve "turkish" kelimesi yazma (örn. menemen → "scrambled eggs tomato pepper skillet", fırın sütlaç → "baked rice pudding clay bowl", mercimek çorbası → "red lentil soup bowl", tavuk sote → "chicken stir fry peppers pan", karnıyarık → "stuffed eggplant minced meat"), "tur": "tatlı" ya da "tuzlu", "ogun": "Kahvaltı"|"Öğle Yemeği"|"Akşam Yemeği"|"Atıştırmalık"|"Tatlı"|"İçecek", "sure": "20 dk" gibi, "zorluk": "Kolay"|"Orta"|"Zor", "aciklama": tek cümlelik iştah açıcı tanım, "mutfak": yemeğin ait olduğu ülke mutfağı (örn. "Türk mutfağı", "İtalyan mutfağı", "Fransız mutfağı", "Japon mutfağı", "Meksika mutfağı", "Hint mutfağı", "Yunan mutfağı", "Amerikan mutfağı"), "bayrak": o ülkenin bayrak emojisi (örn. "🇹🇷", "🇮🇹"), "yore": Türk yemeğiyse bilinen yöresi (örn. "Ege", "Karadeniz", "Gaziantep", "Adana", "Konya"), bilinmiyorsa ya da Türk yemeği değilse "", "besin": {"kalori": porsiyon başı yaklaşık kcal (sayı), "protein": gram (sayı), "karbonhidrat": gram (sayı), "yag": gram (sayı)}, "maliyet": {"toplam": tarifteki tüm malzemeler marketten alınsa yaklaşık kaç TL tutar (sayı; sadece kullanılan miktar kadar, 2026 Türkiye market fiyatlarıyla; ölçü için: 1 L süt ~55 TL, 1 yumurta ~10 TL, 1 kg beyaz peynir ~450 TL, 1 kg kaşar ~550 TL, 1 kg tereyağı ~750 TL, 1 kg kıyma ~1000 TL, 1 kg tavuk göğsü ~320 TL, 1 kg domates ~60 TL, 1 kg patates ~35 TL, 1 kg soğan ~30 TL, 1 kg un ~40 TL, 1 kg pirinç ~95 TL, 500 g makarna ~35 TL, 1 L ayçiçek yağı ~110 TL, 1 L zeytinyağı ~450 TL, 1 kg şeker ~55 TL, 1 ekmek ~17 TL), "kisiBasi": kişi başı TL (sayı)}, "malzemeler": miktarlı string listesi, "eksik_malzemeler": string listesi, "adimlar": kısa ve net adım listesi (4-7 adım)}`;

const DIYETLER = {
  "vejetaryen": "vejetaryen (et, tavuk, balık yok)",
  "vegan": "vegan (hiçbir hayvansal ürün yok: et, süt, yumurta, bal, tereyağı yok)",
  "glütensiz": "glütensiz (buğday unu, irmik, bulgur, arpa, normal ekmek yok)",
  "şekersiz": "rafine şekersiz (şeker yerine meyve, bal ya da pekmez gibi doğal tatlandırıcılar)",
  "laktozsuz": "laktozsuz (süt, peynir, yoğurt, tereyağı, krema yok)",
  "çocuk dostu": "çocuklar için uygun (acısız, kolay yenir, sevimli)"
};

const ALETLER = {
  "ocak": "ocak", "fırın": "fırın", "airfryer": "Airfryer (sıcak hava fritözü)", "mikrodalga": "mikrodalga fırın",
  "tost makinesi": "tost makinesi", "blender": "blender / rondo", "düdüklü": "düdüklü tencere", "su ısıtıcı": "su ısıtıcı (kettle)"
};

// Kullanıcı tercihlerini (kişi, diyet, süre, aletler, bütçe) talimata çevirir
export function tercihKurallari(tercih, { kisiSatiri = true } = {}) {
  const diyet = (Array.isArray(tercih?.diyet) ? tercih.diyet : []).filter(d => DIYETLER[d]);
  const kisi = Math.min(12, Math.max(1, parseInt(tercih?.kisi) || 2));
  const sure = [10, 15, 20, 30, 60].includes(+tercih?.sure) ? +tercih.sure : 0;
  const ZORLUK = {
    kolay: "Zorluk: KOLAY. Yeni başlayan biri bile yapabilsin: az adım (en fazla 6), az malzeme, bıçak ve ocak kullanımı az, özel teknik yok. \"zorluk\" alanı \"Kolay\" olsun.",
    orta: "Zorluk: ORTA. Biraz mutfak deneyimi isteyen, ev yemeği düzeyinde tarifler. \"zorluk\" alanı \"Orta\" olsun.",
    usta: "Zorluk: USTA. Kendini geliştirmek isteyen biri için daha iddialı tarifler: hamur açma, özel teknikler, katmanlı tatlar olabilir. Adımları yine açık ve anlaşılır yaz. \"zorluk\" alanı \"Usta\" olsun."
  };
  const zorluk = ZORLUK[tercih?.zorluk] || "";
  const aletler = (Array.isArray(tercih?.aletler) ? tercih.aletler : []).filter(a => ALETLER[a]);
  return [
    aletler.length ? `Kullanıcının mutfağında SADECE şu pişirme aletleri var: ${aletler.map(a => ALETLER[a]).join(", ")}. Tarifler yalnızca bunlarla yapılabilsin; listede olmayan aleti (ör. fırın yoksa fırın) KULLANMA.${aletler.includes("airfryer") ? " Uygun olduğunda Airfryer'ı tercih et ve sıcaklık/süreyi Airfryer'a göre ver." : ""}` : "",
    tercih?.cocukSef ? "ÇOCUK ŞEF MODU (çok önemli, kesinlikle uy): Bu tarifleri 8-12 yaşında bir çocuk TEK BAŞINA, güvenle yapacak. BIÇAK (tereyağı bıçağı hariç), OCAK, FIRIN, AIRFRYER, kızgın yağ, kaynar su, rende ve blender GEREKTİREN tarif önerme. Sadece karıştırma, ezme, elle koparma, sürme, dizme, kalıba koyma, buzdolabında bekletme, mikrodalgada en fazla 1 dakika ısıtma gibi güvenli işler olsun (ör. meyveli yoğurt kasesi, peynirli dürüm, muzlu yulaf kavanozu, bisküvili pasta, ev yapımı enerji topu, meyve şiş, sandviç). Malzemeler zaten doğranmış ya da elle bölünebilir olsun (domates yerine çeri domates gibi). Adımları kısa, neşeli ve çok net yaz; her tarifin son adımında elleri yıkamayı ve ortalığı toplamayı hatırlat. \"zorluk\" alanı \"Kolay\" olsun." : "",
    tercih?.cocukla ? "Bu tarifi bir çocuk bir büyükle birlikte yapacak: kolay ve eğlenceli tarifler seç, adımları kısa ve neşeli bir dille yaz. Bıçak, ocak, fırın, blender ya da sıcak bir şey gereken HER adımın sonuna \"(Bir büyükten yardım iste)\" ekle. Çocuğun tek başına yapabileceği adımları (karıştırma, süsleme, ölçme) ayrı adım yap." : "",
    tercih?.ekonomik ? "Ekonomik ol: ucuz, kolay bulunan malzemelerle doyurucu tarifler öner; pahalı malzemelerden (et, peynir çeşitleri, kuruyemiş) kaçın ya da az kullan." : "",
    kisiSatiri ? `Malzeme miktarları ${kisi} kişilik olsun.` : "",
    diyet.length ? `Diyet kuralları, KESİNLİKLE uy: ${diyet.map(d => DIYETLER[d]).join("; ")}. Bu kurallara uymayan malzemeleri kullanma.` : "",
    sure ? `Her tarifin toplam hazırlama ve pişirme süresi en fazla ${sure} dakika olsun; "sure" alanı bunu aşmasın.` : "",
    zorluk
  ].filter(Boolean).join("\n");
}

// Dolapta Ne Var? için Türk ev mutfağı vurgusu
export const TURK_MUTFAGI = `Türk ev mutfağı ağırlıklı öner: annelerin, ninelerin ev usulü sıcaklığında tarifler; uygun olduğunda yöresel lezzetlere (Ege, Karadeniz, Güneydoğu, İç Anadolu…) yer ver. Ölçüleri Türk mutfağındaki gibi ver (su bardağı, yemek kaşığı, çay kaşığı, tutam). Arada bir dünya mutfağından da öneri olabilir.`;

// Saçma tarif uydurmasın diye kalite kuralı (Dolapta Ne Var?)
export const KALITE = `KALİTE KURALLARI (çok önemli):
- Sadece gerçekten var olan, insanların bilip sevdiği, denenmiş tarifler öner. Adı ve yapılışı gerçek hayattaki tarifle aynı olsun.
- Malzemeleri zorla birleştirip tuhaf yemekler UYDURMA (ör. "sütlü mercimek çorbası", "yoğurtlu makarna tatlısı", tatlı ile tuzluyu karıştıran garip şeyler).
- Kullanıcının bütün malzemelerini kullanmak zorunda değilsin; tarife uyanları kullan, uymayanları dışarıda bırak.
- Elindeki malzemeler bir kategoriye uymuyorsa, o kategoride bilinen bir tarif seç ve gereken temel malzemeleri "eksik_malzemeler" listesine yaz (en fazla 3).
- Ölçüler, süre ve adımlar birbiriyle tutarlı olsun; tarif adımları gerçekten o yemeği ortaya çıkarsın.`;

// Kullanıcının beğendiği / beğenmediği tariflerden zevk notu çıkarır
export function zevkNotu(begen, begenme) {
  const b = temizListe(begen, 10, 60), m = temizListe(begenme, 10, 60);
  return [
    b.length ? `Kullanıcının daha önce beğendiği tarifler: ${b.join(", ")}. Zevkine benzer ama AYNI OLMAYAN tarifler öner.` : "",
    m.length ? `Kullanıcının beğenmediği tarifler: ${m.join(", ")}. Bunlara benzeyen tarifler önerme.` : ""
  ].filter(Boolean).join("\n");
}

export const temizMetin = (m, max = 40) => String(m ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export const temizListe = (liste, max = 30, uzunluk = 40) =>
  (Array.isArray(liste) ? liste : []).map(m => String(m).trim().slice(0, uzunluk)).filter(Boolean).slice(0, max);

// Ne Alsam? uygulaması bu projenin yapay zekâ servislerini kullanır (ayrı bir sitede çalışır)
const IZINLI = /^https:\/\/ne-alsam[a-z0-9-]*\.vercel\.app$|^http:\/\/localhost(:\d+)?$/;
// Başka siteden gelen isteğe izin verir; ön kontrol (OPTIONS) isteğiyse cevaplayıp true döndürür
export function cors(req, res) {
  const origin = req.headers?.origin || "";
  if (IZINLI.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") { res.status(204).end(); return true; }
  return false;
}

// Gemini'ye sorar; json=true ise ayrıştırılmış JSON döndürür, değilse düz metin
export async function gemini({ parts, json = true, temperature = 0.9, maxTokens = 4096, timeout = 50000, model: istenenModel }) {
  if (dilBaglam.getStore() === "en") parts = [...parts, { text: EN_NOTU }];
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Hata(500, "Sunucuda GEMINI_API_KEY ayarlanmamış.");
  const model = istenenModel || process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
  const bitis = Date.now() + timeout;
  // dusunme: 0 = en az düşünme (yeni modeller), 1 = düşünme kapalı (2.5 modelleri), 2 = ayar yok
  const sor = (dusunme) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    signal: AbortSignal.timeout(Math.max(1000, bitis - Date.now())),
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        ...(json ? { responseMimeType: "application/json" } : {}),
        temperature,
        maxOutputTokens: maxTokens,
        ...(dusunme === 0 ? { thinkingConfig: { thinkingLevel: "minimal" } } : dusunme === 1 ? { thinkingConfig: { thinkingBudget: 0 } } : {})
      }
    })
  });
  let r;
  try {
    r = await sor(0);
    if (r.status === 400) r = await sor(1);
    if (r.status === 400) r = await sor(2);
    // Google geçici olarak meşgulse (500/502/503/504) kısa bir bekleyip bir kez daha dene
    if ([500, 502, 503, 504].includes(r.status) && bitis - Date.now() > 6000) {
      console.error("Gemini geçici hata, tekrar deneniyor:", model, r.status);
      await new Promise(o => setTimeout(o, 1200));
      r = await sor(0);
      if (r.status === 400) r = await sor(1);
      if (r.status === 400) r = await sor(2);
    }
  } catch (e) {
    if (e && (e.name === "TimeoutError" || e.name === "AbortError")) { const h = new Hata(504, "Çok uzun sürdü, lütfen tekrar dene."); h.ust = 504; throw h; }
    throw e;
  }
  if (r.status === 429) { const h = new Hata(429, "Çok fazla istek geldi, biraz bekleyip tekrar dene."); h.ust = 429; throw h; }
  if (!r.ok) {
    console.error("Gemini hatası:", model, r.status, (await r.text()).slice(0, 500));
    const h = new Hata(502, r.status === 503 ? "Yapay zekâ şu an çok yoğun. Birkaç saniye sonra tekrar dene." : "Yapay zekâ şu an cevap veremedi. Birazdan tekrar dene.");
    h.ust = r.status; throw h;
  }
  const data = await r.json();
  const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
  if (!json) return text.trim();
  const eslesme = text.match(/[\[{][\s\S]*[\]}]/);
  try { return JSON.parse(eslesme ? eslesme[0] : text); }
  catch { console.error("Gemini bozuk JSON:", model, data?.candidates?.[0]?.finishReason, text.slice(0, 200)); const h = new Hata(502, "Yapay zekânın cevabı yarım kaldı, tekrar dene."); h.ust = "json"; throw h; }
}

// Dolapta Ne Var? için dayanıklı çağrı: model yoğunsa yedek modellere geçer,
// yarım ya da boş cevapta tekrar dener. Diğer uygulamalar gemini()'yi olduğu gibi kullanır.
const GECICI = new Set([429, 500, 502, 503, 504, 404, "json", "bos"]);
export async function geminiGuvenli(ayar, { dogrula, sure = 52000 } = {}) {
  const ana = ayar.model || process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
  const modeller = [...new Set([ana, "gemini-flash-latest", "gemini-2.5-flash-lite", "gemini-2.5-flash"])];
  const bitis = Date.now() + sure;
  let sonHata = null, maxTokens = ayar.maxTokens || 4096;
  for (let i = 0; i < modeller.length; i++) {
    const kalan = bitis - Date.now();
    if (i > 0 && kalan < 9000) break;
    try {
      const sonuc = await gemini({ ...ayar, model: modeller[i], maxTokens, timeout: Math.min(ayar.timeout || 50000, kalan) });
      if (sonuc === "" || (dogrula && !dogrula(sonuc))) { const h = new Hata(502, "Yapay zekânın cevabı eksik geldi, tekrar dene."); h.ust = "bos"; throw h; }
      if (i > 0) console.error("Yedek model kullanıldı:", modeller[i]);
      return sonuc;
    } catch (e) {
      sonHata = e;
      if (!(e instanceof Hata) || !GECICI.has(e.ust)) throw e;
      if (e.ust === "json") maxTokens = Math.min(8192, Math.round(maxTokens * 1.6));
      console.error("Gemini denemesi başarısız:", modeller[i], e.ust);
    }
  }
  throw sonHata || new Hata(502, "Yapay zekâ şu an cevap veremedi. Birazdan tekrar dene.");
}


// --- Akışlı (streaming) cevap: JSON dizisindeki her nesneyi tamamlanır tamamlanmaz verir ---
// Böylece ilk tarif 2-4 saniyede ekrana gelir; diğerleri yazıldıkça arkasından akar.
export function diziAyiklayici(){
  let tampon = "", konum = 0, derinlik = 0, dizgi = false, kacis = false, basla = -1, dizide = false;
  return parca => {
    tampon += parca; const cikti = [];
    for (; konum < tampon.length; konum++) {
      const c = tampon[konum];
      if (dizgi) { if (kacis) kacis = false; else if (c === "\\") kacis = true; else if (c === '"') dizgi = false; continue; }
      if (c === '"') { dizgi = true; continue; }
      if (!dizide) { if (c === "[") { dizide = true; derinlik = 0; } continue; }
      if (c === "{") { if (derinlik === 0) basla = konum; derinlik++; }
      else if (c === "}") { derinlik--; if (derinlik === 0 && basla >= 0) { try { cikti.push(JSON.parse(tampon.slice(basla, konum + 1))); } catch {} basla = -1; } }
    }
    return cikti;
  };
}
async function akisBaglan(model, parts, temperature, maxTokens, bitis){
  const apiKey = process.env.GEMINI_API_KEY;
  const sor = dusunme => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    signal: AbortSignal.timeout(Math.max(1000, bitis - Date.now())),
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: {
      responseMimeType: "application/json", temperature, maxOutputTokens: maxTokens,
      ...(dusunme === 0 ? { thinkingConfig: { thinkingLevel: "minimal" } } : dusunme === 1 ? { thinkingConfig: { thinkingBudget: 0 } } : {})
    } })
  });
  let r = await sor(0);
  if (r.status === 400) r = await sor(1);
  if (r.status === 400) r = await sor(2);
  return r;
}
// Her geçerli nesne için yaz(nesne) çağırır; kaç nesne yazıldığını döndürür.
export async function geminiAkis({ parts, temperature = 0.9, maxTokens = 4096 }, { dogrula, yaz, sure = 52000, enFazla = 10 } = {}) {
  if (dilBaglam.getStore() === "en") parts = [...parts, { text: EN_NOTU }];
  const ana = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
  const modeller = [...new Set([ana, "gemini-flash-latest", "gemini-2.5-flash-lite"])];
  const bitis = Date.now() + sure;
  let yazilan = 0, sonHata = null;
  for (const model of modeller) {
    if (yazilan > 0 || bitis - Date.now() < 9000) break;
    try {
      const r = await akisBaglan(model, parts, temperature, maxTokens, bitis);
      if (!r.ok || !r.body) { sonHata = new Hata(r.status === 429 ? 429 : 502, r.status === 429 ? "Çok fazla istek geldi, biraz bekleyip tekrar dene." : "Yapay zekâ şu an cevap veremedi. Birazdan tekrar dene."); console.error("Gemini akış hatası:", model, r.status); continue; }
      const ayikla = diziAyiklayici(), cozucu = new TextDecoder();
      let sse = "";
      for await (const parca of r.body) {
        sse += cozucu.decode(parca, { stream: true });
        let i;
        while ((i = sse.indexOf("\n")) >= 0) {
          const satir = sse.slice(0, i).trim(); sse = sse.slice(i + 1);
          if (!satir.startsWith("data:")) continue;
          let veri; try { veri = JSON.parse(satir.slice(5)); } catch { continue; }
          const metin = (veri?.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("");
          for (const n of ayikla(metin)) {
            if (yazilan >= enFazla) continue;
            if (dogrula && !dogrula(n)) continue;
            yaz(n); yazilan++;
          }
        }
      }
      if (yazilan > 0) return yazilan;
      sonHata = new Hata(502, "Yapay zekânın cevabı eksik geldi, tekrar dene.");
    } catch (e) {
      if (yazilan > 0) return yazilan; // yarıda kesildiyse gelenler yeter
      sonHata = e && (e.name === "TimeoutError" || e.name === "AbortError") ? new Hata(504, "Çok uzun sürdü, lütfen tekrar dene.") : e;
      console.error("Gemini akış denemesi başarısız:", model, e && e.message);
    }
  }
  if (yazilan > 0) return yazilan;
  throw sonHata || new Hata(502, "Yapay zekâ şu an cevap veremedi. Birazdan tekrar dene.");
}

// Ortak hata cevabı
export function hataCevabi(res, e) {
  if (e instanceof Hata) return res.status(e.status).json({ hata: e.message });
  console.error(e);
  return res.status(500).json({ hata: "Bir şeyler ters gitti, tekrar dene." });
}
