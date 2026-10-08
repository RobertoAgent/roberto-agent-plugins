#!/usr/bin/env node
// Validates the Meta Muse connector: icon, tool classification, tool
// documentation and the CLI and polling fallback, against the server catalog.
//
//   node meta-muse/validate.mjs
//
// Sources (fetched 2026-10-08):
//   https://muse.ai/platform/docs   guidelines (§3.1 read only, §3.2 tool classes, §5.4 and §5.6 tool documentation)
//   Secondary: https://stacktr.ee/blog/muse-connector-platform (icon 512x512 PNG or SVG)
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { MCP_URL, Report, checkIcon, exists, loadCatalog, museClass, readJson, readText } from "../shared/lib/checks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const report = new Report("Meta Muse connector");
const catalog = loadCatalog();

// ------------------------------------------------------------------ icon
for (const file of ["assets/icon-512.png", "assets/icon.svg"]) {
  const icon = checkIcon(join(HERE, file), { exact: 512 });
  report.check(!icon.error, `icon.${file}`, `${file}: 512x512, square, ${icon.bytes} bytes`, `${file}: ${icon.error}`);
}

// ---------------------------------------------------------- classification
const classification = readJson(join(HERE, "tool-classification.json"));
const byName = new Map(classification.tools.map((tool) => [tool.name, tool]));
report.check(classification.tools.length === catalog.tools.length && catalog.tools.every((tool) => byName.has(tool.name)), "classification.coverage", `all ${catalog.tools.length} server tools classified`);
for (const tool of catalog.tools) {
  const entry = byName.get(tool.name);
  if (!entry) continue;
  const expected = museClass(tool);
  report.check(entry.class === expected && entry.sensitive === (expected === "Sensitive write"), `classification.${tool.name}`, `${tool.name}: ${entry.class} (from annotations)`, `${tool.name}: ${entry.class}, annotations say ${expected}`);
  report.check(JSON.stringify(entry.annotations) === JSON.stringify(tool.annotations) && JSON.stringify(entry.scopes_any_of) === JSON.stringify(tool.scopes_any_of), `classification.${tool.name}.sync`, `${tool.name}: annotations and scopes match the catalog`);
  report.check(typeof entry.side_effects === "string" && entry.side_effects.length > 0, `classification.${tool.name}.effects`, `${tool.name}: side effects documented`);
}
report.check(!classification.tools.some((tool) => tool.class === "Read" && !tool.annotations.readOnlyHint), "classification.no-hidden-writes", "no write hidden in a tool classed as Read (§3.2)");

// ------------------------------------------------------- tool documentation
const docs = readText(join(HERE, "tool-documentation.md"));
for (const tool of catalog.tools) {
  const heading = new RegExp(`^### \`${tool.name}\` \\((${museClass(tool).replace(" ", " ")})\\)$`, "m");
  report.check(heading.test(docs), `docs.${tool.name}`, `${tool.name}: section with class "${museClass(tool)}"`);
  const row = docs.split("\n").find((line) => line.startsWith(`| \`${tool.name}\` |`) && /\| (Read|Write|\*\*Sensitive write\*\*) \|/.test(line));
  report.check(row && row.includes(museClass(tool) === "Sensitive write" ? "**Sensitive write**" : `| ${museClass(tool)} |`), `docs.table.${tool.name}`, `${tool.name}: summary table row matches`);
}
for (const section of ["## Setup", "## Permissions", "## Errors", "## Rate limits", "Read Only option"]) report.check(docs.includes(section), `docs.section.${section}`, `tool documentation has "${section}"`);
for (const scope of catalog.scopes) report.check(docs.includes(`\`${scope.scope}\``), `docs.scope.${scope.scope}`, `documents scope ${scope.scope}`);
report.check(docs.includes(MCP_URL), "docs.endpoint", `names the endpoint ${MCP_URL}`);
const limits = catalog.limits;
report.check(docs.includes(`≤${limits.promptLength}`) && docs.includes(`≤${limits.titleLength}`) && docs.includes(`≤${limits.maxOptions}`) && docs.includes(`≤${limits.messageLength}`), "docs.limits", "field limits match the server (prompt, title, options, message text)");

// ---------------------------------------------------------- CLI fallback
report.check(exists(join(HERE, "cli-polling-fallback.md")), "files.cli-polling-fallback.md", "cli-polling-fallback.md present");
const fallback = readText(join(HERE, "cli-polling-fallback.md"));
for (const command of ["setup --claim", "doctor", "install-poller", "answer --id", "ack --id", "job --id", "checkpoint", "handoff --goal", "messages", "working --id", "reply --to"]) report.check(fallback.includes(`roberto hub ${command}`), `fallback.${command}`, `fallback uses "roberto hub ${command}"`);
for (const event of catalog.events) report.check(fallback.includes(`\`${event.name}\``), `fallback.event.${event.name}`, `fallback handles ${event.name}`);

report.exit();
