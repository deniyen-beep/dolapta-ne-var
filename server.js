// Yerel test sunucusu: `GEMINI_API_KEY=... npm run dev` → http://localhost:3000
// (Canlıda Vercel kullanılır; bu dosya sadece bilgisayarında denemek için.)
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import tarif from "./api/tarif.js";
import malzeme from "./api/malzeme.js";
import sef from "./api/sef.js";
import hediye from "./api/hediye.js";
import kart from "./api/kart.js";
import ilgi from "./api/ilgi.js";
import takvim from "./api/takvim.js";
import ilac from "./api/ilac.js";
import eczane from "./api/eczane.js";
import aile from "./api/aile.js";

const PORT = process.env.PORT || 3000;
const TYPES = { ".webp": "image/webp", ".jpg": "image/jpeg", ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".mp3": "audio/mpeg" };

http.createServer(async (req, res) => {
  const api = req.url.startsWith("/api/tarif") ? tarif : req.url.startsWith("/api/malzeme") ? malzeme : req.url.startsWith("/api/sef") ? sef : req.url.startsWith("/api/hediye") ? hediye : req.url.startsWith("/api/kart") ? kart : req.url.startsWith("/api/ilgi") ? ilgi : req.url.startsWith("/api/takvim") ? takvim : req.url.startsWith("/api/ilac") ? ilac : req.url.startsWith("/api/eczane") ? eczane : req.url.startsWith("/api/aile") ? aile : null;
  if (api) {
    req.query = Object.fromEntries(new URL(req.url, "http://x").searchParams);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
    res.status = code => { res.statusCode = code; return res; };
    res.json = obj => { res.setHeader("Content-Type", "application/json; charset=utf-8"); res.end(JSON.stringify(obj)); };
    return api(req, res);
  }
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  const file = join(process.cwd(), path.endsWith("/") ? path + "index.html" : path);
  try {
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404); res.end("Bulunamadı");
  }
}).listen(PORT, () => console.log(`Dolapta Ne Var? → http://localhost:${PORT}`));
