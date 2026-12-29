import { sinirKontrol } from "./_limit.js";
import { geminiGuvenli, geminiAkis, hataCevabi, tercihKurallari, temizListe, TARIF_SEMASI, TURK_MUTFAGI, KALITE, zevkNotu , dilIle } from "./_gemini.js";

const OGUNLER = {
  "kahvaltı": "kahvaltılık tarifler (ör. menemen, omlet, pankek, gözleme, kahvaltılık börek, yumurtalı ekmek)",
  "öğle yemeği": "öğle yemeği için pratik ve hafif tarifler (ör. çorba, makarna, salata, sandviç, tavada pratik yemekler)",
  "akşam yemeği": "akşam yemeği için doyurucu ana yemekler (ör. fırın yemekleri, sulu yemekler, et/tavuk yemekleri, pilav yanında yemekler)",
  "atıştırmalık": "tuzlu atıştırmalıklar (ör. tuzlu kurabiye, poğaça, kraker, peynirli çubuk, mini börek, çıtır atıştırmalıklar); tatlı OLMASIN",
  "tatlı": "tatlılar (ör. kek, kurabiye, sütlü tatlılar, şerbetli tatlılar, pasta)",
  "beslenme": "okula, derse ya da kursa beslenme kutusunda götürülecek SAĞLIKLI atıştırmalıklar: soğuk yenebilen, dökülüp ezilmeyen, akşamdan hazırlanabilen, az şekerli ve doyurucu (ör. yulaflı muzlu kurabiye, peynirli mini kek, sebzeli muffin, nohut topları, ev yapımı granola bar, dürüm, mini sandviç, meyveli yoğurt kavanozu). Kızartma, çok şekerli ve sosu akan tarifler OLMASIN. Açıklamada kutuda kaç saat dayandığını kısaca söyle",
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

  const { malzemeler, tur, tercih, haric, begen, begenme, oncelikli, ara, tek } = req.body || {};
  // Artanı değerlendir: dünden kalan pişmiş yemek ya da malzeme (serbest metin)
  const AYLAR = ["Ocak","Şubat","Mart","Nisan","Mayıs","Haziran","Temmuz","Ağustos","Eylül","Ekim","Kasım","Aralık"];
  // Keşfet: malzeme seçilmeden, kategoriye göre günün önerileri
  const kesfet = !!req.body?.kesfet && !!OGUNLER[tur];
  const artan = String(req.body?.artan ?? "").replace(/[\u0000-\u001f<>{}"`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  if (typeof ara === "string" && ara.trim()) return tarifBul(req, res, ara, malzemeler, tercih);
  if (!Array.isArray(malzemeler) || (malzemeler.length === 0 && !artan && !kesfet) || malzemeler.length > 30) {
    return res.status(400).json({ hata: "Malzeme listesi geçersiz." });
  }
  const temiz = temizListe(malzemeler).join(", ") || "temel mutfak malzemeleri";
  const icecek = !artan && (tur === "içecek" || !!ICECEKLER[tur]);
  const tekMi = !!tek && malzemeler.length === 1;
  const ay = AYLAR[new Date(Date.now() + 3 * 3600000).getUTCMonth()];
  const istek = kesfet
    ? `Kullanıcı malzeme seçmedi; bugün ne pişireceğine karar vermesine yardım ediyorsun. İstenen kategori: ${tur} → ${OGUNLER[tur]}. Türk evlerinde sevilen, markette kolay bulunan malzemelerle yapılan, ${ay} ayına (mevsime) uygun 4 FARKLI tarif öner. Biri çok pratik (en fazla 20 dakika) olsun, hepsi birbirinden farklı türde olsun.`
    : artan
    ? `Kullanıcının elinde önceki günden ARTAN şu var: "${artan}". 4 tarifin HER BİRİNDE bu artanı ana malzeme olarak kullan ve onu YENİ, farklı bir yemeğe dönüştür (ör. artan pilavdan pilav köftesi, peynirli pilav topları ya da sütlaç; artan tavuktan tavuklu börek, salata ya da dürüm; bayat ekmekten tirit, ekmek tatlısı ya da kruton). Artanı sadece yeniden ısıtmak tarif sayılmaz. Tariflerin en az biri çok pratik (15 dakikayı geçmeyen) olsun. Malzeme listesinde artanı "artan ..." diye yaz. Adımların birinde kısaca şunu hatırlat: pişmiş yemek buzdolabında en fazla 2-3 gün bekler ve bir kereden fazla ısıtılmaz.`
    : tekMi
    ? `Kullanıcının elinde SADECE "${temiz}" var. "${temiz}" her tarifin ana malzemesi olsun. Tarifler GERÇEKTEN neredeyse sadece "${temiz}" ile yapılabilsin. Yanına yalnızca su, tuz, karabiber, sıvı yağ ve tereyağı koyabilirsin; bunları eksik sayma. En az 2 tarif başka HİÇBİR malzeme istemesin (eksik_malzemeler boş). Sadece 1 tarifte, gerçekten şartsa, en fazla 1 ek malzeme (örn. şeker, un, yumurta) olabilir; onu hem "malzemeler" listesine miktarıyla yaz hem "eksik_malzemeler" listesine ekle. Ana malzemesi başka bir şey olan tarif önerme (örn. sütle çay ya da kahve değil, sütün kendisi ana olsun). Birbirinden çok farklı TAM 3 tarif öner (farklı pişirme yöntemleri ve farklı öğünler; ${OGUNLER[tur] ? `hepsi şu kategoriden: ${tur}` : "örneğin biri kahvaltılık, biri ana yemek ya da atıştırmalık, biri farklı bir fikir"}).`
    : OGUNLER[tur]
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
${kesfet ? "" : `Kullanıcının elindeki malzemeler: ${temiz}.`}${artan ? " (Bunlar evde olan diğer malzemeler; artanla uyanları kullanabilirsin.)" : ""}
${istek}
${tercihKurallari(tercih)}
${TURK_MUTFAGI}
${KALITE}
${zevkNotu(begen, begenme)}
${acil.length ? `Şu malzemelerin son kullanma tarihi yaklaşıyor, bozulmadan değerlendirilmeli: ${acil.join(", ")}. Her tarifte bunlardan EN AZ birini mutlaka kullan.` : ""}
${onceki.length ? `Bu tarifleri daha önce önerdin, bunlardan FARKLI tarifler öner: ${onceki.join(", ")}.` : ""}
${tekMi ? "3" : artan || kesfet ? "4" : "Bu malzemelerle yapılabilecek 4"} tarif öner. Kısa ve öz yaz.
Tuz, yağ, su, karabiber, salça gibi temel mutfak malzemelerini her evde var say.
MALZEME KURALI: Adımlarda geçen HER malzeme "malzemeler" listesinde miktarıyla yazılı olsun (eksik olanlar dahil). "eksik_malzemeler" sadece kullanıcının elinde OLMAYAN ve su, tuz, karabiber, yağ dışındaki malzemeleri içersin; elindekileri ve bu temel şeyleri asla yazma. Hiç eksik yoksa boş dizi [] ver.
SADECE geçerli bir JSON dizisi döndür. Her öğe şu alanlara sahip olsun:
${TARIF_SEMASI}
Hepsi Türkçe olsun.`;

  const tekDogru = t => t && t.ad && Array.isArray(t.adimlar) && t.adimlar.length;
  const sicaklik = onceki.length ? 1.0 : 0.9;
  // Akışlı mod: her tarif yazılır yazılmaz bir satır olarak gönderilir (NDJSON)
  if (req.body?.akis) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    const yaz = o => res.write(JSON.stringify(o) + "\n");
    try {
      await geminiAkis({ parts: [{ text: prompt }], temperature: sicaklik }, { dogrula: tekDogru, yaz: t => yaz({ tarif: t }), enFazla: tekMi ? 3 : 4 });
      yaz({ bitti: true });
    } catch (e) {
      yaz({ hata: (e && e.status && e.message) || "Yapay zekâ şu an cevap veremedi. Birazdan tekrar dene." });
    }
    return res.end();
  }
  try {
    const tarifler = await geminiGuvenli({ parts: [{ text: prompt }], temperature: sicaklik }, { dogrula: s => Array.isArray(s) && s.length > 0 && s.every(tekDogru) });
    return res.status(200).json({ tarifler: Array.isArray(tarifler) ? tarifler : [] });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

// "Bunu nasıl yaparım?": adı verilen yemeğin tarifi; evde olmayanlar eksik listesine
async function tarifBul(req, res, ara, malzemeler, tercih) {
  const ad = String(ara).replace(/[\u0000-\u001f<>{}]/g, " ").trim().slice(0, 80);
  if (ad.length < 2) return res.status(400).json({ hata: "Hangi yemeği aradığını yaz." });
  const evde = temizListe(Array.isArray(malzemeler) ? malzemeler : [], 30);
  const prompt = `Sen deneyimli bir Türk ev aşçısısın. Kullanıcı şu yemeğin tarifini istiyor: "${ad}".
Bu, gerçekten var olan bilinen bir yemekse onun en bilinen, ev usulü tarifini ver. Yazım hatası varsa en yakın bilinen yemeği seç. Yemek değilse ya da uygunsuz bir şeyse, adı "ad" olan ve buna en yakın bilinen bir yemeğin tarifini ver.
${evde.length ? `Kullanıcının evinde şunlar var: ${evde.join(", ")}. Tarifte gereken ama bu listede OLMAYAN malzemeleri "eksik_malzemeler" listesine yaz (tuz, karabiber, yağ ve su hariç; en fazla 10).` : `Kullanıcının evinde ne olduğunu bilmiyoruz. Tarifteki ana malzemeleri (tuz, karabiber, yağ ve su hariç) "eksik_malzemeler" listesine yaz (en fazla 10), alışveriş listesine ekleyebilsin.`}
${tercihKurallari(tercih)}
${KALITE}
Adımlarda geçen HER malzeme "malzemeler" listesinde miktarıyla yazılı olsun.
SADECE 1 öğeli geçerli bir JSON dizisi döndür. Öğe şu alanlara sahip olsun:
${TARIF_SEMASI}
Hepsi Türkçe olsun.`;
  try {
    const tarifler = await geminiGuvenli({ parts: [{ text: prompt }], temperature: 0.4 }, { dogrula: s => Array.isArray(s) && s.length > 0 && s[0] && s[0].ad && Array.isArray(s[0].adimlar) && s[0].adimlar.length });
    return res.status(200).json({ tarifler: tarifler.slice(0, 1) });
  } catch (e) {
    return hataCevabi(res, e);
  }
}

export default dilIle(handler);
