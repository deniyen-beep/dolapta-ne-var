import { sinirKontrol } from "./_limit.js";
import { geminiGuvenli, hataCevabi, tercihKurallari, temizListe, TARIF_SEMASI, TURK_MUTFAGI, KALITE, zevkNotu , dilIle } from "./_gemini.js";

const OGUNLER = {
  "kahvaltı": "kahvaltılık tarifler (ör. menemen, omlet, pankek, gözleme, kahvaltılık börek, yumurtalı ekmek)",
  "öğle yemeği": "öğle yemeği için pratik ve hafif tarifler (ör. çorba, makarna, salata, sandviç, tavada pratik yemekler)",
  "akşam yemeği": "akşam yemeği için doyurucu ana yemekler (ör. fırın yemekleri, sulu yemekler, et/tavuk yemekleri, pilav yanında yemekler)",
  "atıştırmalık": "tuzlu atıştırmalıklar (ör. tuzlu kurabiye, poğaça, kraker, peynirli çubuk, mini börek, çıtır atıştırmalıklar); tatlı OLMASIN",
  "tatlı": "tatlılar (ör. kek, kurabiye, sütlü tatlılar, şerbetli tatlılar, pasta)",
  "sahur": "Ramazan sahuru için tok tutan, susatmayan tarifler (ör. yumurtalı yemekler, yulaf, peynirli börek, çorba; çok tuzlu ve acılı olmasın)",
  "iftar": "Ramazan iftarı için tarifler: çorba, ana yemek, iftariyelik ya da hafif tatlı; mideyi yormayan, geleneksel iftar sofrasına uygun"
};

// İçecekler bölümü
const ICECEKLER = {
  "milkshake": "milkshake (süt ve dondurma ya da donmuş muz ile yoğun, köpüklü; çikolatalı, çilekli, muzlu, karamelli, kurabiyeli gibi)",
  "smoothie": "smoothie (meyve, yoğurt ya da süt ile blenderda; donmuş meyve, yulaf, bal, fıstık ezmesi eklenebilir)",
  "frozen": "frozen içecek (buzla blenderdan geçirilmiş, buz gibi, granita kıvamında; limonlu, çilekli, karpuzlu, naneli gibi)",
  "soğuk kahve": "soğuk kahve (iced latte, frappe, cold brew, dalgona, buzlu mocha gibi)",
  "ferahlatıcı": "ferahlatıcı soğuk içecek (ev yapımı limonata, buzlu çay, ayran çeşitleri, şerbet, naneli soda, meyveli su gibi)",
  "sıcak içecek": "sıcak içecek (salep, sıcak çikolata, sütlü kahveler, bitki çayları, tarçınlı süt, boza değil)"
};

async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ hata: "Sadece POST isteği kabul edilir." });
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({ hata: "Sunucuda GEMINI_API_KEY ayarlanmamış." });
  const sinir = sinirKontrol(req, "tarif", 30, 6);
  if (sinir) return res.status(429).json({ hata: sinir });

  const { malzemeler, tur, tercih, haric, begen, begenme, oncelikli } = req.body || {};
  if (!Array.isArray(malzemeler) || malzemeler.length === 0 || malzemeler.length > 30) {
    return res.status(400).json({ hata: "Malzeme listesi geçersiz." });
  }
  const temiz = temizListe(malzemeler).join(", ");
  const icecek = tur === "içecek" || !!ICECEKLER[tur];
  const istek = OGUNLER[tur]
    ? `İstenen kategori: ${tur} → ${OGUNLER[tur]}. 4 tarifin hepsi bu kategoriden olsun.`
    : "4 tarif farklı kategorilerden olsun: 1 kahvaltı, 1 öğle ya da akşam yemeği, 1 tuzlu atıştırmalık, 1 tatlı.";
  const onceki = temizListe(haric, 20);
  const acil = temizListe(oncelikli, 10);

  const prompt = icecek ? `Sen deneyimli bir barista ve içecek ustasısın.
Kullanıcının elindeki malzemeler: ${temiz}.
${ICECEKLER[tur] ? `İstenen içecek türü: ${ICECEKLER[tur]}. 4 tarifin hepsi bu türden olsun.` : "4 içecek farklı türlerden olsun (ör. milkshake, smoothie, frozen, soğuk kahve, limonata, sıcak içecek)."}
${tercihKurallari(tercih)}
${zevkNotu(begen, begenme)}
${acil.length ? `Şu malzemelerin son kullanma tarihi yaklaşıyor: ${acil.join(", ")}. Uygun düşen içeceklerde bunları kullan.` : ""}
${onceki.length ? `Bunları daha önce önerdin, FARKLI içecekler öner: ${onceki.join(", ")}.` : ""}
Sadece bilinen, gerçekten lezzetli, kafe ve evlerde yapılan içecekler öner; tuhaf karışımlar uydurma. Kullanıcının bütün malzemelerini kullanmak zorunda değilsin; içeceğe uymayan malzemeyi (ör. soğan, et) kesinlikle kullanma. Eksik ama şart olanları "eksik_malzemeler" listesine yaz (en fazla 3).
Ölçüleri bardak, su bardağı, top (dondurma), adet, yemek kaşığı ve ml ile ver. Adımlarda blender süresini, buzun ve servis bardağının nasıl hazırlanacağını, süslemeyi anlat.
"ogun" alanı "İçecek", "tur" alanı içecek tatlıysa "tatlı" değilse "tuzlu" olsun. "mutfak" alanına içeceğin bilinen kökenini yaz (örn. "Amerikan mutfağı", "İtalyan mutfağı", "Türk mutfağı").
SADECE geçerli bir JSON dizisi döndür. Her öğe şu alanlara sahip olsun:
${TARIF_SEMASI}
Hepsi Türkçe olsun.` : `Sen deneyimli ve pratik bir Türk ev aşçısısın.
Kullanıcının elindeki malzemeler: ${temiz}.
${istek}
${tercihKurallari(tercih)}
${TURK_MUTFAGI}
${KALITE}
${zevkNotu(begen, begenme)}
${acil.length ? `Şu malzemelerin son kullanma tarihi yaklaşıyor, bozulmadan değerlendirilmeli: ${acil.join(", ")}. Her tarifte bunlardan EN AZ birini mutlaka kullan.` : ""}
${onceki.length ? `Bu tarifleri daha önce önerdin, bunlardan FARKLI tarifler öner: ${onceki.join(", ")}.` : ""}
Bu malzemelerle yapılabilecek 4 tarif öner. Kısa ve öz yaz.
Tuz, yağ, su, karabiber, salça gibi temel mutfak malzemelerini her evde var say.
SADECE geçerli bir JSON dizisi döndür. Her öğe şu alanlara sahip olsun:
${TARIF_SEMASI}
Hepsi Türkçe olsun.`;

  try {
    const tarifler = await geminiGuvenli({ parts: [{ text: prompt }], temperature: onceki.length ? 1.0 : 0.9 }, { dogrula: s => Array.isArray(s) && s.length > 0 && s.every(t => t && t.ad && Array.isArray(t.adimlar) && t.adimlar.length) });
    return res.status(200).json({ tarifler: Array.isArray(tarifler) ? tarifler : [] });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

export default dilIle(handler);
