// يجهّز dist/_worker.js لـ Cloudflare Pages (يدمج صفحات HTML داخل الـ Worker)
import fs from "node:fs";
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
const out = read("./src/worker.js")
  .replace('import STORE from "./store.html";', "const STORE = " + JSON.stringify(read("./src/store.html")) + ";")
  .replace('import ADMIN from "./admin.html";', "const ADMIN = " + JSON.stringify(read("./src/admin.html")) + ";");
fs.mkdirSync(new URL("./dist/", import.meta.url), { recursive: true });
fs.writeFileSync(new URL("./dist/_worker.js", import.meta.url), out);
fs.writeFileSync(new URL("./dist/robots.txt", import.meta.url), "User-agent: *\nDisallow: /admin\n");
console.log("dist/_worker.js ready");
