import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const root = resolve(process.env.TT_ROOT || resolve(import.meta.dirname, ".."));
const port = Number(process.env.PORT || 4173);
const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".webmanifest": "application/manifest+json",
  ".png": "image/png"
};
createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = resolve(root, `.${pathname === "/" ? "/index.html" : pathname}`);
    const relative = file.slice(root.length + 1);
    if (!file.startsWith(`${root}${sep}`) || relative.split(sep).some(part => part.startsWith("."))
      || /backup.*\.json$/i.test(file) || !types[extname(file)]) {
      res.writeHead(404).end("Not found");
      return;
    }
    const content = await readFile(file);
    res.writeHead(200, {
      "Content-Type": types[extname(file)], "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }).end(content);
  } catch (error) {
    console.error("Local server request failed:", error.message);
    res.writeHead(404).end("Not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`Tennis Tracker: http://127.0.0.1:${port}`));
