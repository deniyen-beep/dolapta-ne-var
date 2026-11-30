// MediTime — küçük veri deposu
// Canlıda Upstash Redis kullanır (Vercel → Storage → Upstash for Redis bağlanınca ortam değişkenleri kendiliğinden gelir).
// Yerelde denemek için: DEPO_BELLEK=1 (veriler sadece bellekte durur).
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOK = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const bellek = new Map();
const kumeler = new Map();
const sureler = new Map();

export const depoHazir = () => !!(URL_ && TOK) || process.env.DEPO_BELLEK === "1";

async function komut(...args) {
  const r = await fetch(URL_, { method: "POST", headers: { Authorization: `Bearer ${TOK}`, "Content-Type": "application/json" }, body: JSON.stringify(args), signal: AbortSignal.timeout(8000) });
  const j = await r.json();
  if (j.error) throw new Error("Depo: " + j.error);
  return j.result;
}
const bitti = k => sureler.has(k) && sureler.get(k) < Date.now() && (bellek.delete(k), sureler.delete(k), true);

export async function oku(k) {
  if (!URL_) { bitti(k); return bellek.has(k) ? JSON.parse(bellek.get(k)) : null; }
  const v = await komut("GET", k);
  return v == null ? null : JSON.parse(v);
}
export async function yaz(k, v, saniye) {
  const s = JSON.stringify(v);
  if (!URL_) { bellek.set(k, s); if (saniye) sureler.set(k, Date.now() + saniye * 1000); return; }
  return saniye ? komut("SET", k, s, "EX", saniye) : komut("SET", k, s);
}
export async function sil(k) { if (!URL_) { bellek.delete(k); return; } return komut("DEL", k); }
// Bir kez: anahtar yoksa yazar ve true döner (bildirimlerin iki kez gitmemesi için)
export async function birKez(k, saniye) {
  if (!URL_) { bitti(k); if (bellek.has(k)) return false; bellek.set(k, "1"); sureler.set(k, Date.now() + saniye * 1000); return true; }
  return (await komut("SET", k, "1", "NX", "EX", saniye)) === "OK";
}
export async function kumeEkle(k, v) { if (!URL_) { (kumeler.get(k) || kumeler.set(k, new Set()).get(k)).add(v); return; } return komut("SADD", k, v); }
export async function kumeCikar(k, v) { if (!URL_) { kumeler.get(k)?.delete(v); return; } return komut("SREM", k, v); }
export async function kume(k) { if (!URL_) return [...(kumeler.get(k) || [])]; return (await komut("SMEMBERS", k)) || []; }
