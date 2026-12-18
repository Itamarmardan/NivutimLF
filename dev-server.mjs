// Local dev server: serves public/ and routes /api/* to the Netlify function. `netlify dev` works too.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.DEV_INSECURE_COOKIES ??= "1";
const { default: api } = await import("./netlify/functions/api.mjs");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

export function start(port = 8888) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://" + req.headers.host);
      if (url.pathname.startsWith("/api/")) {
        const chunks = []; for await (const c of req) chunks.push(c);
        const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
        const r = await api(new Request(url, { method: req.method, headers: req.headers, body }), { ip: req.socket.remoteAddress });
        const headers = {}; r.headers.forEach((v, k) => { if (k !== "set-cookie") headers[k] = v; });
        const sc = r.headers.getSetCookie(); if (sc.length) headers["set-cookie"] = sc;
        res.writeHead(r.status, headers); res.end(Buffer.from(await r.arrayBuffer())); return;
      }
      let p = url.pathname === "/" ? "/index.html" : url.pathname === "/admin" ? "/admin.html" : url.pathname;
      const file = path.normalize(path.join(root, p));
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end("not found"); return; }
      res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }); fs.createReadStream(file).pipe(res);
    } catch (e) { console.error(e); res.writeHead(500); res.end("error"); }
  });
  return new Promise((ok) => server.listen(port, () => ok(server)));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) { await start(Number(process.env.PORT || 8888)); console.log("http://localhost:" + (process.env.PORT || 8888)); }
