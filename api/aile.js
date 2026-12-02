// MediTime — aile grubu ve sunucudan bildirim
// Gizlilik: ilaç adı, gücü, miktarı, rengi ve nasıl alındığı telefonlarda şifrelenir (AES-GCM, anahtar ECDH ile
// sadece takip eden kişi ve ilgili üyenin telefonunda hesaplanır). Sunucu sadece saatleri ve plan bilgisini görür;
// bildirimlerde ilaç numarası gider, adı telefon kendi listesinden bulur.
// POST { islem: "kur", ad, onay }              → takip eden kişi için aile grubu ve davet kodu
// POST { islem: "katil", kod, ad, onay }       → davet koduyla gruba katılma
// POST { islem: "tek" }                       → aile grubu olmadan, sadece kendi hatırlatmaları için kayıt (uygulama kapalıyken bildirim)
// POST { islem: "push", uid, token, abonelik } → bu telefonun bildirim aboneliğini kaydet
// POST { islem: "senk", uid, token, ozet }     → bu telefonun ilaç özetini gönder; aile durumunu al
// POST { islem: "aldim", uid, token, gun, anahtarlar } → bildirimdeki "Aldım" düğmesi
// POST { islem: "ayril", uid, token }          → gruptan ayrıl, bu telefonun verilerini sil
// POST { islem: "tasiKoy", id, veri }         → yeni adrese taşınma: şifreli yedeği 24 saat sakla (sunucu kodu ve içeriği bilmez)
// POST { islem: "tasiAl", id }                → şifreli yedeği geri ver
// GET  ?islem=anahtar                          → bildirim için genel anahtar
// GET  ?islem=tara                             → (her 5 dakikada bir zamanlayıcı çağırır) saati gelen ve kaçırılan dozlar için bildirim gönderir
import crypto from "node:crypto";
import webpush from "web-push";
import { oku, yaz, sil, birKez, kumeEkle, kumeCikar, kume, depoHazir } from "./_depo.js";
import { sinirKontrol } from "./_limit.js";

const HARF = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const kodUret = () => Array.from(crypto.randomBytes(6), b => HARF[b % HARF.length]).join("");
const idUret = () => crypto.randomBytes(9).toString("base64url");
const temiz = (s, n = 40) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const acikAnahtar = j => j && j.kty === "EC" && j.crv === "P-256" && typeof j.x === "string" && typeof j.y === "string" && j.x.length < 60 && j.y.length < 60 ? { kty: "EC", crv: "P-256", x: j.x, y: j.y } : null;
const GUN_U = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];

async function vapid() {
  let v = await oku("vapid");
  if (!v) { v = webpush.generateVAPIDKeys(); await yaz("vapid", v); }
  return v;
}
async function giris(b) {
  const uid = temiz(b.uid, 20), u = uid && await oku("uye:" + uid);
  if (!u || !b.token || u.token !== String(b.token)) return null;
  return { uid, u };
}

// ---- İlaç planı (uygulamadakiyle aynı kurallar) ----
const dkS = s => { const [h, m] = String(s).split(":").map(Number); return h * 60 + m; };
const gunFark = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
function yerelZaman(tz) {
  const d = new Date(Date.now() + (Number.isFinite(Number(tz)) ? Number(tz) : 180) * 60000);
  return { gun: d.toISOString().slice(0, 10), dk: d.getUTCHours() * 60 + d.getUTCMinutes(), hg: d.getUTCDay() };
}
function planli(m, gun, hg) {
  if (m.plan === "gerekirse") return false;
  if (m.baslangic && gun < m.baslangic) return false;
  if (m.bitis && gun > m.bitis) return false;
  if (m.durdu && gun >= m.durdu) return false;
  if (m.plan === "gunler") return (m.gunler || []).includes(hg);
  if (m.plan === "aralik") { const f = gunFark(m.baslangic || gun, gun); return f >= 0 && f % Math.max(2, m.aralik || 2) === 0; }
  return true;
}
function bugunkuDozlar(ozet, z) {
  const out = [];
  for (const m of ozet.ilaclar || []) if (planli(m, z.gun, z.hg)) for (const s of m.saatler || []) out.push({ m, saat: s, key: m.id + "@" + s });
  return out.sort((a, b) => a.saat.localeCompare(b.saat));
}
const alindiMi = (u, gun, key) => u.ozet?.kayit?.[gun]?.[key] || u.uzak?.[gun]?.[key];

// Bir üyenin bugünkü durumu (takip eden kişinin ekranı için)
function durumOzeti(u) {
  if (!u.ozet) return { ad: u.ad, rol: u.rol, bos: true };
  const z = yerelZaman(u.ozet.tz), ds = bugunkuDozlar(u.ozet, z);
  const liste = ds.map(d => {
    const k = alindiMi(u, z.gun, d.key), f = z.dk - dkS(d.saat);
    const durum = k ? (k.d === "skip" ? "atlandi" : "alindi") : f >= (u.gecikme || 30) ? "kacirildi" : f >= 0 ? "simdi" : "bekliyor";
    return { saat: d.saat, id: d.m.id, durum, t: k?.t || null };
  });
  const gizli = Object.fromEntries((u.ozet.ilaclar || []).filter(m => m.gizli).map(m => [m.id, m.gizli]));
  return { ad: u.ad, rol: u.rol, liste, gizli, acik: u.acik || null, guncel: u.guncel || null, push: !!u.push };
}

async function pushGonder(uid, u, yuk) {
  if (!u?.push) return false;
  try {
    await webpush.sendNotification(u.push, JSON.stringify(yuk), { TTL: 3600, urgency: "high" });
    return true;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) { delete u.push; await yaz("uye:" + uid, u); }
    else console.error("Bildirim gönderilemedi:", e.statusCode || e.message);
    return false;
  }
}

async function tara(site) {
  const v = await vapid();
  webpush.setVapidDetails(site, v.publicKey, v.privateKey);
  let gonderilen = 0;
  for (const aid of await kume("aileler")) {
    const aile = await oku("aile:" + aid);
    if (!aile) { await kumeCikar("aileler", aid); continue; }
    const uyeler = {};
    for (const uid of aile.uyeler || []) { const u = await oku("uye:" + uid); if (u) uyeler[uid] = u; }
    for (const [uid, u] of Object.entries(uyeler)) {
      if (!u.ozet) continue;
      const z = yerelZaman(u.ozet.tz), once = (u.ozet.once || []).filter(n => n > 0 && n <= 240).sort((a, b) => a - b);
      // Gece yarısını geçen dozlar için yarının ilk dozlarına da "önceden" hatırlatma
      const yarin = { gun: new Date(Date.parse(z.gun + "T12:00:00Z") + 864e5).toISOString().slice(0, 10), hg: (z.hg + 1) % 7 };
      for (const d of bugunkuDozlar(u.ozet, yarin)) {
        const fark = dkS(d.saat) + 1440 - z.dk, kim = `${yarin.gun}:${uid}:${d.key}`, o = once.find(n => fark > 0 && fark <= n);
        if (o == null || !(await birKez(`h:${kim}:o${o}`, 86400))) continue;
        for (const n of once.filter(n => n > o)) await birKez(`h:${kim}:o${n}`, 86400);
        if (await pushGonder(uid, u, { tip: "once", dk: fark, saat: d.saat, uid, ilac: d.m.id, baslik: `${fark} dk sonra ilaç zamanı`, govde: `Saat ${d.saat}`, tag: `once-${yarin.gun}-${d.saat}` })) gonderilen++;
      }
      for (const d of bugunkuDozlar(u.ozet, z)) {
        if (alindiMi(u, z.gun, d.key)) continue;
        const fark = dkS(d.saat) - z.dk, kim = `${z.gun}:${uid}:${d.key}`;
        const govde = `Saat ${d.saat} · ayrıntılar için dokun`, bilgi = { saat: d.saat, uid, ilac: d.m.id };
        const veri = { dozlar: [[u.ozet.pid, d.key]], gun: z.gun, uzak: { uid, token: u.token } };
        // 1) İlaçtan önce (en yakın süre için bir kez)
        const o = once.find(n => fark > 0 && fark <= n);
        if (o != null && await birKez(`h:${kim}:o${o}`, 86400)) {
          for (const n of once.filter(n => n > o)) await birKez(`h:${kim}:o${n}`, 86400);
          if (await pushGonder(uid, u, { ...bilgi, tip: "once", dk: fark, baslik: `${fark} dk sonra ilaç zamanı`, govde: `Saat ${d.saat}`, tag: `once-${z.gun}-${d.saat}` })) gonderilen++;
        }
        // 2) Saatinde ve 15 dk sonra bir kez daha
        if (fark <= 0 && fark > -15 && await birKez(`h:${kim}:z`, 86400)) {
          if (await pushGonder(uid, u, { ...bilgi, tip: "zaman", baslik: "İlaç zamanı", govde, tag: `ilac-${z.gun}-${d.key}`, israr: true, veri })) gonderilen++;
        } else if (fark <= -15 && fark > -60 && await birKez(`h:${kim}:z2`, 86400)) {
          await birKez(`h:${kim}:z`, 86400);
          if (await pushGonder(uid, u, { ...bilgi, tip: "bekliyor", baslik: "İlaç dozu bekliyor", govde, tag: `ilac-${z.gun}-${d.key}`, israr: true, veri })) gonderilen++;
        }
        // 3) Gecikince takip eden kişiye haber
        const gec = u.gecikme || 30;
        if (-fark >= gec && -fark < gec + 240) for (const [tid, t] of Object.entries(uyeler)) {
          if (tid === uid || t.rol !== "takipci" || !t.push) continue;
          if (!(await birKez(`t:${tid}:${kim}`, 86400))) continue;
          if (await pushGonder(tid, t, { ...bilgi, tip: "aile", uyeAd: u.ad, dk: -fark, baslik: `${u.ad} ilacını almadı`, govde: `Saat ${d.saat} dozu ${-fark} dakikadır bekliyor. Bir arayıp sormak ister misin?`, tag: `aile-${kim}`, israr: true })) gonderilen++;
        }
      }
    }
  }
  return gonderilen;
}

export default async function handler(req, res) {
  const b = req.method === "POST" ? (req.body || {}) : (req.query || {});
  const islem = b.islem;
  if (!depoHazir()) return res.status(503).json({ hata: "Aile özelliği için sunucuda veri deposu henüz bağlanmamış.", kurulum: true });
  try {
    if (islem === "anahtar") return res.status(200).json({ anahtar: (await vapid()).publicKey });

    if (islem === "tara") {
      const site = `https://${req.headers?.host || "meditime.app"}`;
      return res.status(200).json({ tamam: true, gonderilen: await tara(site) });
    }
    if (req.method !== "POST") return res.status(405).json({ hata: "Sadece POST." });

    if (islem === "tasiKoy" || islem === "tasiAl") {
      const sinir = sinirKontrol(req, "aile-" + islem, 30, 6);
      if (sinir) return res.status(429).json({ hata: sinir });
      const id = String(b.id || "");
      if (!/^[a-f0-9]{32}$/.test(id)) return res.status(400).json({ hata: "Kod okunamadı." });
      if (islem === "tasiKoy") {
        const veri = String(b.veri || "");
        if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(veri) || veri.length > 900000) return res.status(400).json({ hata: "Bilgiler çok büyük ya da okunamadı." });
        await yaz("tasi:" + id, veri, 86400);
        return res.status(200).json({ tamam: true });
      }
      const veri = await oku("tasi:" + id);
      if (!veri) return res.status(404).json({ hata: "Bu kod bulunamadı ya da süresi doldu. Eski uygulamada yeni bir kod al." });
      return res.status(200).json({ veri });
    }
    if (islem === "tek") {
      const sinir = sinirKontrol(req, "aile-tek", 30, 5);
      if (sinir) return res.status(429).json({ hata: sinir });
      const aid = idUret(), uid = idUret(), token = crypto.randomBytes(18).toString("base64url");
      await yaz("uye:" + uid, { aid, ad: "", rol: "tek", token, gecikme: 30, katilma: Date.now() });
      await yaz("aile:" + aid, { kod: null, tek: true, uyeler: [uid], t: Date.now() });
      await kumeEkle("aileler", aid);
      return res.status(200).json({ uid, token, rol: "tek" });
    }
    if (islem === "kur" || islem === "katil") {
      const sinir = sinirKontrol(req, "aile", 20, 5);
      if (sinir) return res.status(429).json({ hata: sinir });
      if (b.onay !== true) return res.status(400).json({ hata: "Devam etmek için paylaşım onayı gerekli." });
      const ad = temiz(b.ad, 20), acik = acikAnahtar(b.acik);
      if (!acik) return res.status(400).json({ hata: "Şifreleme anahtarı oluşturulamadı. Uygulamayı güncelleyip tekrar dene." });
      if (!ad) return res.status(400).json({ hata: "Adını yaz." });
      let aid, aile;
      if (islem === "kur") {
        aid = idUret();
        let kod; for (let i = 0; i < 5; i++) { kod = kodUret(); if (!(await oku("kod:" + kod))) break; }
        aile = { kod, uyeler: [], t: Date.now(), takipciAcik: acik };
        await yaz("kod:" + kod, aid);
        await kumeEkle("aileler", aid);
      } else {
        const kod = temiz(b.kod, 10).toUpperCase().replace(/[^A-Z0-9]/g, "");
        aid = kod && await oku("kod:" + kod);
        aile = aid && await oku("aile:" + aid);
        if (!aile) return res.status(404).json({ hata: "Bu davet kodu bulunamadı. Kodu kontrol et." });
        if ((aile.uyeler || []).length >= 12) return res.status(400).json({ hata: "Bu grup dolu." });
      }
      const uid = idUret(), token = crypto.randomBytes(18).toString("base64url");
      const rol = islem === "kur" ? "takipci" : "takip";
      await yaz("uye:" + uid, { aid, ad, rol, token, acik, gecikme: 30, katilma: Date.now(), onay: Date.now() });
      aile.uyeler = [...(aile.uyeler || []), uid];
      await yaz("aile:" + aid, aile);
      return res.status(200).json({ uid, token, rol, kod: aile.kod, takipciAcik: aile.takipciAcik });
    }

    const g = await giris(b);
    if (!g) return res.status(401).json({ hata: "Aile grubuna bağlantı bulunamadı. Yeniden katılman gerekebilir.", cikis: true });
    const { uid, u } = g;

    if (islem === "push") {
      const a = b.abonelik;
      if (!a || typeof a.endpoint !== "string" || !/^https:\/\//.test(a.endpoint) || !a.keys?.p256dh || !a.keys?.auth) return res.status(400).json({ hata: "Bildirim aboneliği okunamadı." });
      u.push = { endpoint: a.endpoint.slice(0, 1000), keys: { p256dh: String(a.keys.p256dh).slice(0, 200), auth: String(a.keys.auth).slice(0, 100) } };
      await yaz("uye:" + uid, u);
      return res.status(200).json({ tamam: true });
    }

    if (islem === "senk") {
      const o = b.ozet || {};
      if (o && Array.isArray(o.ilaclar)) {
        u.ozet = {
          pid: temiz(o.pid, 20), tz: Math.max(-720, Math.min(840, Number.isFinite(Number(o.tz)) ? Number(o.tz) : 180)),
          once: (Array.isArray(o.once) ? o.once : []).map(Number).filter(n => n > 0 && n <= 240).slice(0, 4),
          ilaclar: o.ilaclar.slice(0, 40).map(m => ({
            id: temiz(m.id, 16), plan: temiz(m.plan, 10),
            gizli: typeof m.gizli === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(m.gizli) && m.gizli.length < 2400 ? m.gizli : undefined,
            gunler: (Array.isArray(m.gunler) ? m.gunler : []).map(Number).filter(n => n >= 0 && n <= 6), aralik: Number(m.aralik) || 2,
            saatler: (Array.isArray(m.saatler) ? m.saatler : []).filter(s => /^\d{2}:\d{2}$/.test(s)).slice(0, 12),
            baslangic: temiz(m.baslangic, 10), bitis: temiz(m.bitis, 10), durdu: temiz(m.durdu, 10)
          })),
          kayit: {}
        };
        for (const [gun, gv] of Object.entries(o.kayit || {}).slice(-8)) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(gun)) continue;
          u.ozet.kayit[gun] = {};
          for (const [k, v] of Object.entries(gv || {}).slice(0, 80)) if (v && (v.d === "ok" || v.d === "skip")) u.ozet.kayit[gun][temiz(k, 40)] = { d: v.d, t: Number(v.t) || 0 };
        }
        if (o.gecikme) u.gecikme = Math.max(10, Math.min(180, Number(o.gecikme) || 30));
        u.guncel = Date.now();
        await yaz("uye:" + uid, u);
      }
      const aile = await oku("aile:" + u.aid);
      let uyeler = [];
      if (aile && u.rol === "takipci") {
        for (const id of aile.uyeler || []) {
          if (id === uid) continue;
          const x = await oku("uye:" + id);
          if (x) uyeler.push({ id, ...durumOzeti(x) });
        }
      }
      return res.status(200).json({ rol: u.rol, kod: aile?.kod, uzak: u.uzak || {}, uyeler, uyeSayisi: (aile?.uyeler || []).length });
    }

    if (islem === "aldim") {
      const gun = temiz(b.gun, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(gun)) return res.status(400).json({ hata: "Gün okunamadı." });
      u.uzak = u.uzak || {};
      for (const k of Object.keys(u.uzak)) if (k < gun.slice(0, 8)) delete u.uzak[k];
      u.uzak[gun] = u.uzak[gun] || {};
      for (const k of (Array.isArray(b.anahtarlar) ? b.anahtarlar : []).slice(0, 10)) u.uzak[gun][temiz(k, 40)] = { d: "ok", t: Date.now() };
      await yaz("uye:" + uid, u);
      return res.status(200).json({ tamam: true });
    }

    if (islem === "ayril") {
      const aile = await oku("aile:" + u.aid);
      if (aile) {
        aile.uyeler = (aile.uyeler || []).filter(x => x !== uid);
        if (!aile.uyeler.length) { await sil("aile:" + u.aid); if (aile.kod) await sil("kod:" + aile.kod); await kumeCikar("aileler", u.aid); }
        else await yaz("aile:" + u.aid, aile);
      }
      await sil("uye:" + uid);
      return res.status(200).json({ tamam: true });
    }

    return res.status(400).json({ hata: "Bilinmeyen işlem." });
  } catch (e) {
    console.error("Aile servisi:", e?.message);
    return res.status(500).json({ hata: "Şu an bağlanılamadı. Biraz sonra tekrar dene." });
  }
}
