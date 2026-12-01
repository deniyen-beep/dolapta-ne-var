// MediTime (İlaç Saatim) — service worker
// Uygulamanın telefona yüklenebilmesi, internet yokken açılması ve bildirim düğmelerinin çalışması için.
const CACHE = "ilac-v17";
const SHELL = ["/ilac/", "/ilac/manifest.json", "/ilac/icon-192.png", "/ilac/icon-512.png", "/ilac/apple-touch-icon.png", "/ilac/logo.png", "/ilac/huzur.mp3"];

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("ilac-") && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Önce internetteki en yeni sürüm; internet yoksa kaydedilen sürüm
self.addEventListener("fetch", e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith("/ilac/")) return;
  const sayfa = req.mode === "navigate" || url.pathname === "/ilac/" || url.pathname.endsWith(".html");
  e.respondWith(
    fetch(sayfa ? new Request(req.url.split("?")[0], { cache: "no-store" }) : req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(sayfa ? "/ilac/" : req, copy)); }
      return res;
    }).catch(() => caches.match(sayfa ? "/ilac/" : req).then(r => r || caches.match("/ilac/")))
  );
});

// Sunucudan gelen bildirim (aile grubu): ilaç saati, ilaçtan önce, aileden biri ilacını almadı
// Sunucu bildirime ilaç adı koymaz (adlar şifreli). Adı bu telefondaki listeden bulup gösteririz.
async function ilacAdi(uid, id) {
  try { const r = await (await caches.open("meditime-adlar")).match("/ilac/_adlar.json"); if (!r) return ""; const h = await r.json(); return (h[uid] || {})[id] || ""; } catch { return ""; }
}
async function bildirimGoster(v) {
  const veri = v.veri || {};
  if (String(v.tag || "").startsWith("aile-")) veri.ac = "aile";
  let baslik = v.baslik || "MediTime", govde = v.govde || "";
  const ad = v.ilac ? await ilacAdi(v.uid, v.ilac) : "";
  if (ad) {
    if (v.tip === "zaman") { baslik = `${ad} zamanı`; govde = `Saat ${v.saat}`; }
    else if (v.tip === "once") { baslik = `${v.dk} dk sonra: ${ad}`; govde = `Saat ${v.saat}`; }
    else if (v.tip === "bekliyor") { baslik = `${ad} dozu bekliyor`; govde = `Saat ${v.saat} dozunu henüz almadın`; }
    else if (v.tip === "aile") { govde = `Saat ${v.saat} · ${ad} dozu ${v.dk} dakikadır bekliyor. Bir arayıp sormak ister misin?`; }
  }
  const o = { body: govde, icon: "/ilac/icon-192.png", badge: "/ilac/icon-192.png", tag: v.tag || "meditime", renotify: true, requireInteraction: !!v.israr, vibrate: [300, 150, 300], data: veri };
  if (veri.dozlar) o.actions = [{ action: "aldim", title: "✓ Aldım" }, { action: "ertele", title: "10 dk ertele" }];
  await self.registration.showNotification(baslik, o);
  // Uygulama zaten ekrandaysa kendi hatırlatma ekranını gösteriyor; aynı bildirimi iki kez göstermeyelim
  if (["zaman", "once", "bekliyor"].includes(v.tip)) {
    const acik = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).some(c => c.visibilityState === "visible" && new URL(c.url).pathname.startsWith("/ilac"));
    if (acik) for (const n of await self.registration.getNotifications({ tag: o.tag })) n.close();
  }
}
self.addEventListener("push", e => {
  let v = {};
  try { v = e.data ? e.data.json() : {}; } catch { v = { govde: e.data && e.data.text() }; }
  e.waitUntil(bildirimGoster(v));
});

// Bildirime veya düğmelerine ("Aldım", "10 dk ertele") dokununca
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const veri = e.notification.data || {};
  const islem = e.action === "aldim" || e.action === "ertele" ? e.action : "";
  // Sunucudan gelen bildirimde "Aldım": uygulamayı açmadan sunucuya kaydet
  const uzaktan = islem === "aldim" && veri.uzak && veri.dozlar
    ? fetch("/api/aile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ islem: "aldim", uid: veri.uzak.uid, token: veri.uzak.token, gun: veri.gun, anahtarlar: veri.dozlar.map(d => d[1]) }) }).catch(() => {})
    : null;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
      const acik = list.find(c => new URL(c.url).pathname.startsWith("/ilac/"));
      if (acik) {
        acik.postMessage(islem ? { tip: islem, dozlar: veri.dozlar, gun: veri.gun } : { tip: veri.ac ? "ac-" + veri.ac : "kontrol" });
        return acik.focus();
      }
      if (uzaktan) return uzaktan;
      let adres = "/ilac/";
      if (islem && veri.dozlar) adres += `?islem=${islem}&gun=${encodeURIComponent(veri.gun)}&d=${encodeURIComponent(JSON.stringify(veri.dozlar))}`;
      else if (veri.ac) adres += `?ac=${veri.ac}`;
      return self.clients.openWindow(adres);
    })
  );
});
