#!/usr/bin/env node
// Repository hygiene: no secrets, email addresses, non-public hosts, ids or local
// paths in any committed text file, no key or env files, and every relative
// Markdown link points at a file that exists.
import { dirname, join, normalize } from "node:path";
import { REPO_ROOT, Report, exists, hygieneScan, listFiles, readText } from "../shared/lib/checks.mjs";

const report = new Report("Repository hygiene");
const files = listFiles(REPO_ROOT, { skip: [".git", "node_modules", "dist"] });
hygieneScan(report, REPO_ROOT, { files });
const forbidden = files.filter((file) => /(^|\/)\.env(\.|$)|\.pem$|\.key$|id_rsa|\.p12$/.test(file));
report.check(forbidden.length === 0, "hygiene.files", "no env files, keys or certificates", `forbidden files: ${forbidden.join(", ")}`);

const broken = [];
let links = 0;
for (const file of files.filter((name) => name.endsWith(".md"))) {
  for (const match of readText(join(REPO_ROOT, file)).matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = match[1].split("#")[0];
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    links += 1;
    const path = target.startsWith("/") ? join(REPO_ROOT, target) : join(REPO_ROOT, dirname(file), target);
    if (!exists(normalize(path))) broken.push(`${file} -> ${match[1]}`);
  }
}
report.check(broken.length === 0, "hygiene.links", `${links} relative Markdown links, all resolve`, `broken links: ${broken.join(", ")}`);
report.exit();
