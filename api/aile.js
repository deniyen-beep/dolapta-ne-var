// MediTime — aile grubu ve sunucudan bildirim
// POST { islem: "kur", ad, onay }              → takip eden kişi için aile grubu ve davet kodu
// POST { islem: "katil", kod, ad, onay }       → davet koduyla gruba katılma
// POST { islem: "push", uid, token, abonelik } → bu telefonun bildirim aboneliğini kaydet
// POST { islem: "senk", uid, token, ozet }     → bu telefonun ilaç özetini gönder; aile durumunu al
// POST { islem: "aldim", uid, token, gun, anahtarlar } → bildirimdeki "Aldım" düğmesi
// POST { islem: "ayril", uid, token }          → gruptan ayrıl, bu telefonun verilerini sil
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
const miktar = m => `${String(m.miktar ?? 1).replace(".", ",")} ${m.birim || ""}`.trim();

// Bir üyenin bugünkü durumu (takip eden kişinin ekranı için)
function durumOzeti(u) {
  if (!u.ozet) return { ad: u.ad, rol: u.rol, bos: true };
  const z = yerelZaman(u.ozet.tz), ds = bugunkuDozlar(u.ozet, z);
  const liste = ds.map(d => {
    const k = alindiMi(u, z.gun, d.key), f = z.dk - dkS(d.saat);
    const durum = k ? (k.d === "skip" ? "atlandi" : "alindi") : f >= (u.gecikme || 30) ? "kacirildi" : f >= 0 ? "simdi" : "bekliyor";
    return { saat: d.saat, ad: d.m.ad, guc: d.m.guc || "", miktar: miktar(d.m), renk1: d.m.renk1, renk2: d.m.renk2, form: d.m.form, durum, t: k?.t || null };
  });
  return { ad: u.ad, rol: u.rol, liste, guncel: u.guncel || null, push: !!u.push };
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
        if (await pushGonder(uid, u, { baslik: `${fark} dk sonra: ${d.m.ad}`, govde: `${d.saat} · ${d.m.ad}${d.m.guc ? " " + d.m.guc : ""} — ${miktar(d.m)}`, tag: `once-${yarin.gun}-${d.saat}` })) gonderilen++;
      }
      for (const d of bugunkuDozlar(u.ozet, z)) {
        if (alindiMi(u, z.gun, d.key)) continue;
        const fark = dkS(d.saat) - z.dk, kim = `${z.gun}:${uid}:${d.key}`;
        const govde = `${d.saat} · ${d.m.ad}${d.m.guc ? " " + d.m.guc : ""} — ${miktar(d.m)}${d.m.nasil && d.m.nasil !== "Fark etmez" ? " (" + d.m.nasil + ")" : ""}`;
        const veri = { dozlar: [[u.ozet.pid, d.key]], gun: z.gun, uzak: { uid, token: u.token } };
        // 1) İlaçtan önce (en yakın süre için bir kez)
        const o = once.find(n => fark > 0 && fark <= n);
        if (o != null && await birKez(`h:${kim}:o${o}`, 86400)) {
          for (const n of once.filter(n => n > o)) await birKez(`h:${kim}:o${n}`, 86400);
          if (await pushGonder(uid, u, { baslik: `${fark} dk sonra: ${d.m.ad}`, govde, tag: `once-${z.gun}-${d.saat}` })) gonderilen++;
        }
        // 2) Saatinde ve 15 dk sonra bir kez daha
        if (fark <= 0 && fark > -15 && await birKez(`h:${kim}:z`, 86400)) {
          if (await pushGonder(uid, u, { baslik: `${d.m.ad} zamanı`, govde, tag: `ilac-${z.gun}-${d.key}`, israr: true, veri })) gonderilen++;
        } else if (fark <= -15 && fark > -60 && await birKez(`h:${kim}:z2`, 86400)) {
          await birKez(`h:${kim}:z`, 86400);
          if (await pushGonder(uid, u, { baslik: `${d.m.ad} dozu bekliyor`, govde, tag: `ilac-${z.gun}-${d.key}`, israr: true, veri })) gonderilen++;
        }
        // 3) Gecikince takip eden kişiye haber
        const gec = u.gecikme || 30;
        if (-fark >= gec && -fark < gec + 240) for (const [tid, t] of Object.entries(uyeler)) {
          if (tid === uid || t.rol !== "takipci" || !t.push) continue;
          if (!(await birKez(`t:${tid}:${kim}`, 86400))) continue;
          if (await pushGonder(tid, t, { baslik: `${u.ad} ilacını almadı`, govde: `Saat ${d.saat} · ${d.m.ad} dozu ${-fark} dakikadır bekliyor. Bir arayıp sormak ister misin?`, tag: `aile-${kim}`, israr: true })) gonderilen++;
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

    if (islem === "kur" || islem === "katil") {
      const sinir = sinirKontrol(req, "aile", 20, 5);
      if (sinir) return res.status(429).json({ hata: sinir });
      if (b.onay !== true) return res.status(400).json({ hata: "Devam etmek için paylaşım onayı gerekli." });
      const ad = temiz(b.ad, 20);
      if (!ad) return res.status(400).json({ hata: "Adını yaz." });
      let aid, aile;
      if (islem === "kur") {
        aid = idUret();
        let kod; for (let i = 0; i < 5; i++) { kod = kodUret(); if (!(await oku("kod:" + kod))) break; }
        aile = { kod, uyeler: [], t: Date.now() };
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
      await yaz("uye:" + uid, { aid, ad, rol, token, gecikme: 30, katilma: Date.now(), onay: Date.now() });
      aile.uyeler = [...(aile.uyeler || []), uid];
      await yaz("aile:" + aid, aile);
      return res.status(200).json({ uid, token, rol, kod: aile.kod });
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
            id: temiz(m.id, 16), ad: temiz(m.ad, 40), guc: temiz(m.guc, 20), miktar: Number(m.miktar) || 1, birim: temiz(m.birim, 14), form: temiz(m.form, 12),
            renk1: temiz(m.renk1, 9), renk2: temiz(m.renk2, 9), nasil: temiz(m.nasil, 20), plan: temiz(m.plan, 10),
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
        if (!aile.uyeler.length) { await sil("aile:" + u.aid); await sil("kod:" + aile.kod); await kumeCikar("aileler", u.aid); }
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
