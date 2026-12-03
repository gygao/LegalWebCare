import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const local = process.argv.includes("--local");
const domain = local ? "example.com" : process.env.SITE_DOMAIN?.trim().toLowerCase();
const siteKey = local ? "1x00000000000000000000AA" : process.env.TURNSTILE_SITE_KEY?.trim();
const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;

if (!domain || !hostname.test(domain) || (!local && ["example.com", "example.net", "example.org"].includes(domain))) {
  throw new Error("Set SITE_DOMAIN in .env.local to the production hostname.");
}
if (!siteKey || !/^[a-z0-9_-]{10,128}$/i.test(siteKey) || (!local && /^\dx0{20}/.test(siteKey))) {
  throw new Error("Set TURNSTILE_SITE_KEY in .env.local to the production widget's public site key.");
}

const project = new URL("../", import.meta.url);
const output = new URL("dist/", project);
const template = await readFile(new URL("index.html", project), "utf8");
const html = template.replaceAll("__CONTACT_EMAIL__", "hello@" + domain)
  .replaceAll("__TURNSTILE_SITE_KEY__", siteKey);
await mkdir(output, { recursive: true });
await Promise.all([
  writeFile(new URL("index.html", output), html),
  copyFile(new URL("styles.css", project), new URL("styles.css", output)),
  copyFile(new URL("script.js", project), new URL("script.js", output)),
  writeFile(new URL("_routes.json", output), '{"version":1,"include":["/api/inquiries"],"exclude":[]}\n'),
]);
