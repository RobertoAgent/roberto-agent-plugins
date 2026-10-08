#!/usr/bin/env node
// Validates the Cursor Marketplace plugin (cursor-grok-bot/plugin), its
// header-auth alternative, and the repository's marketplace manifest.
//
//   node cursor-grok-bot/validate.mjs
//
// Sources (fetched 2026-10-08):
//   https://cursor.com/docs/reference/plugins.md   (manifest, variables, skills, logos, submission checklist)
//   https://cursor.com/docs/plugins.md             (local testing, team marketplaces)
//   https://cursor.com/docs/mcp.md                 (remote servers, OAuth, redirect URIs, interpolation)
//   https://cursor.com/marketplace-publisher-terms (§3.1 no fees, §3.3 permissive licenses only)
//   https://cursor.com/help/grok-bot/routines.md   (webhook routines)
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KNOWN_WORDS,
  MCP_URL,
  REPO_ROOT,
  Report,
  SECRET_PATTERNS,
  checkIcon,
  checkSkill,
  exists,
  listFiles,
  loadCatalog,
  nonEmpty,
  readJson,
  readText,
} from "../shared/lib/checks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(HERE, "plugin");
const report = new Report("Cursor Marketplace plugin (Grok Bot)");
const catalog = loadCatalog();
const toolNames = new Set(catalog.tools.map((tool) => tool.name));
const NAME_RULE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/; // lowercase kebab-case: alphanumerics, hyphens, periods; start/end alphanumeric
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MANIFEST_KEYS = ["name", "description", "version", "author", "homepage", "repository", "license", "keywords", "logo", "rules", "agents", "skills", "commands", "hooks", "mcpServers", "variables"];
const VARIABLE_KEYWORDS = ["type", "title", "description", "default", "enum", "const", "properties", "required", "items", "minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "pattern"];
const PERMISSIVE = ["Apache-2.0", "MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC"];

const relativePath = (value) => typeof value === "string" && value.length > 0 && !value.startsWith("/") && !/^[A-Za-z]:/.test(value) && !value.split("/").includes("..");

function checkManifest(dir, label, { expectVariables }) {
  const path = join(dir, label === "plugin" ? ".cursor-plugin/plugin.json" : "plugin.json");
  if (!report.check(exists(path), `${label}.manifest`, `${label}: manifest present`)) return null;
  const manifest = readJson(path);
  const extra = Object.keys(manifest).filter((key) => !MANIFEST_KEYS.includes(key));
  report.check(extra.length === 0, `${label}.manifest.keys`, `${label}: only documented manifest fields`, `${label}: undocumented fields ${extra.join(", ")}`);
  report.check(typeof manifest.name === "string" && NAME_RULE.test(manifest.name) && !/--|\.\./.test(manifest.name), `${label}.name`, `${label}: name "${manifest.name}" is lowercase kebab-case`);
  report.check(nonEmpty(manifest.description), `${label}.description`, `${label}: description present (${(manifest.description ?? "").length} chars)`);
  report.check(typeof manifest.version === "string" && SEMVER.test(manifest.version), `${label}.version`, `${label}: version ${manifest.version} is semver`);
  report.check(nonEmpty(manifest.author?.name), `${label}.author`, `${label}: author.name "${manifest.author?.name}"`);
  report.check(Array.isArray(manifest.keywords) && manifest.keywords.every((keyword) => nonEmpty(keyword)), `${label}.keywords`, `${label}: ${manifest.keywords?.length ?? 0} keywords`);
  report.check(PERMISSIVE.includes(manifest.license), `${label}.license`, `${label}: license ${manifest.license} is permissive (Publisher Terms §3.3)`);
  if (manifest.homepage !== undefined) report.check(/^https:\/\//.test(manifest.homepage), `${label}.homepage`, `${label}: homepage is https`);
  if (manifest.logo !== undefined) {
    report.check(relativePath(manifest.logo), `${label}.logo.path`, `${label}: logo "${manifest.logo}" is a relative path`);
    if (label === "plugin") {
      const icon = checkIcon(join(dir, manifest.logo));
      report.check(!icon.error, `${label}.logo.image`, `${label}: logo ${icon.width}x${icon.height}, square`, `${label}: logo ${icon.error}`);
    }
  }
  if (expectVariables) {
    const variables = manifest.variables;
    const ok = variables && variables.type === "object" && variables.properties && typeof variables.properties === "object";
    report.check(ok, `${label}.variables`, `${label}: variables is { "type": "object", "properties": ... }`);
    if (ok) {
      const keywords = new Set();
      const walk = (schema) => {
        for (const [key, value] of Object.entries(schema)) {
          keywords.add(key);
          if (key === "properties") for (const child of Object.values(value)) walk(child);
          if (key === "items" && value && typeof value === "object") walk(value);
        }
      };
      walk(variables);
      const unsupported = [...keywords].filter((key) => !VARIABLE_KEYWORDS.includes(key));
      report.check(unsupported.length === 0, `${label}.variables.keywords`, `${label}: only supported JSON Schema keywords`, `${label}: unsupported keywords ${unsupported.join(", ")}`);
    }
  } else {
    report.check(manifest.variables === undefined, `${label}.no-variables`, `${label}: no variables (OAuth needs no user-supplied secret)`);
  }
  return manifest;
}

function checkMcp(dir, label, manifest, { expectHeaders }) {
  const path = join(dir, "mcp.json");
  if (!report.check(exists(path), `${label}.mcp`, `${label}: mcp.json present`)) return;
  const raw = readText(path);
  const mcp = JSON.parse(raw);
  const servers = Object.entries(mcp.mcpServers ?? {});
  report.check(servers.length === 1, `${label}.mcp.single-server`, `${label}: ${servers.length} MCP server`);
  for (const [name, server] of servers) {
    report.check(name === "roberto", `${label}.mcp.server.name`, `${label}: server name "${name}"`);
    report.check(server.url === MCP_URL, `${label}.mcp.server.url`, `${label}: url ${server.url} (permanent origin, https)`);
    report.check(server.command === undefined && server.args === undefined, `${label}.mcp.server.remote`, `${label}: remote server, nothing runs locally`);
    if (server.auth !== undefined) report.check(!server.auth.CLIENT_SECRET || /^\$\{/.test(server.auth.CLIENT_SECRET), `${label}.mcp.auth`, `${label}: no literal client secret`);
    if (expectHeaders) {
      report.check(server.headers?.Authorization === "Bearer ${ROBERTO_HUB_TOKEN}", `${label}.mcp.headers`, `${label}: Authorization: Bearer \${ROBERTO_HUB_TOKEN}`);
    } else {
      report.check(server.headers === undefined, `${label}.mcp.oauth`, `${label}: no headers, so Cursor runs OAuth discovery (DCR, PKCE)`);
    }
  }
  const placeholders = [...raw.matchAll(/\$\{([^}]+)\}/g)].map((match) => match[1]).filter((name) => !name.startsWith("env:") && !["userHome", "workspaceFolder", "workspaceFolderBasename", "pathSeparator", "/", "CURSOR_PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT"].includes(name));
  const declared = Object.keys(manifest?.variables?.properties ?? {});
  const undeclared = placeholders.filter((name) => !declared.includes(name));
  report.check(undeclared.length === 0, `${label}.mcp.variables-declared`, `${label}: every \${VAR} in mcp.json is declared in variables${placeholders.length ? ` (${placeholders.join(", ")})` : " (none used)"}`, `${label}: undeclared ${undeclared.join(", ")}`);
  report.check(!/\$\{(PLUGIN_ROOT|PLUGIN_DATA)\}/.test(raw), `${label}.mcp.no-standard-vars`, `${label}: no \${PLUGIN_ROOT} / \${PLUGIN_DATA} (Cursor doesn't expand them)`);
  const literal = SECRET_PATTERNS.filter(([pattern]) => pattern.test(raw));
  report.check(literal.length === 0, `${label}.mcp.no-secrets`, `${label}: no literal credentials in mcp.json`);
}

// ---------------------------------------------------------------- plugin
const files = listFiles(PLUGIN);
const manifest = checkManifest(PLUGIN, "plugin", { expectVariables: false });
checkMcp(PLUGIN, "plugin", manifest, { expectHeaders: false });
report.check(files.every((file) => /\.(md|json|svg|png)$/.test(file)), "plugin.files.types", `${files.length} files, only markdown, JSON and images (no binaries or scripts)`, `unexpected: ${files.filter((file) => !/\.(md|json|svg|png)$/.test(file)).join(", ")}`);
const executable = files.filter((file) => (statSync(join(PLUGIN, file)).mode & 0o111) !== 0);
report.check(executable.length === 0, "plugin.files.executable", "no executable files", `executable: ${executable.join(", ")}`);
report.check(files.every((file) => relativePath(file)), "plugin.files.paths", "all paths relative, no '..'");
report.check(exists(join(PLUGIN, "README.md")) && /## Install/.test(readText(join(PLUGIN, "README.md"))) && /## Configuration/.test(readText(join(PLUGIN, "README.md"))), "plugin.readme", "README.md documents install, usage and configuration");
report.check(!/\b(price|pricing|subscribe|upgrade|paid plan|pro plan|\$\d)/i.test(readText(join(PLUGIN, "README.md")) + manifest?.description), "plugin.no-pricing", "README and description show no prices or upgrade prompts (Publisher Terms §3.1: free to users)");
const readme = exists(join(PLUGIN, "README.md")) ? readText(join(PLUGIN, "README.md")) : "";
const untabled = catalog.tools.filter((tool) => !readme.includes(`| \`${tool.name}\` |`));
report.check(untabled.length === 0, "plugin.readme.tools", `README lists all ${catalog.tools.length} server tools`, `README tools table misses: ${untabled.map((tool) => tool.name).join(", ")}`);
const unlistedScopes = catalog.scopes.filter((scope) => !readme.includes(`\`${scope.scope}\``));
report.check(unlistedScopes.length === 0, "plugin.readme.scopes", `README names all ${catalog.scopes.length} permissions`, `README misses: ${unlistedScopes.map((scope) => scope.scope).join(", ")}`);

// ----------------------------------------------------------------- skill
const skillDirs = [...new Set(files.filter((file) => file.startsWith("skills/")).map((file) => file.split("/")[1]))];
report.check(skillDirs.includes("roberto-inbox"), "skill.present", "skills/roberto-inbox present");
for (const name of skillDirs) {
  const parsed = checkSkill(report, join(PLUGIN, "skills", name), { idPrefix: `skill.${name}` });
  if (!parsed) continue;
  const body = parsed.body;
  const fields = new Set([...catalog.tools.flatMap((tool) => tool.input.properties), ...KNOWN_WORDS]);
  const mentioned = [...new Set([...body.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((match) => match[1]))];
  const unknown = mentioned.filter((word) => !toolNames.has(word) && !fields.has(word));
  report.check(unknown.length === 0, `skill.${name}.tool-names`, `names ${mentioned.filter((word) => toolNames.has(word)).length} server tools, all exist`, `unknown names: ${unknown.join(", ")}`);
  const events = catalog.events.map((event) => event.name);
  report.check(events.every((event) => body.includes(`\`${event}\``)), `skill.${name}.events`, `handles every server event (${events.join(", ")})`);
  const steps = [...body.matchAll(/^### Step (\d+)\./gm)].map((match) => Number(match[1]));
  report.check(steps.length >= 5 && steps.every((step, index) => step === index + 1), `skill.${name}.steps`, `${steps.length} numbered setup steps`);
  const sections = body.split(/^### Step /m).slice(1);
  report.check(sections.every((section) => /PASS/.test(section)), `skill.${name}.checks`, "every setup step states its PASS condition");
  report.check(/set_callback_webhook/.test(body) && /auth_header_value/.test(body) && /Bearer/.test(body), `skill.${name}.routine`, "registers the routine URL + key with set_callback_webhook (Bearer key)");
  report.check(/acknowledge_answer/.test(body) && /acknowledged_at/.test(body), `skill.${name}.ack`, "acknowledges answers and checks acknowledged_at");
  const messageSection = body.split("**`message.created`:**")[1]?.split(/^\d+\. \*\*/m)[0] ?? "";
  const loop = ["check_messages", "acknowledge_message", "post_message", "reply_to"].map((word) => messageSection.indexOf(`\`${word}\``));
  report.check(loop.every((index) => index >= 0) && loop[0] < loop[1] && loop[1] < loop[2], `skill.${name}.messages`, "message.created loop: check_messages, then acknowledge_message, then post_message with reply_to", `message.created section must call check_messages, acknowledge_message, then post_message with reply_to`);
}

// ------------------------------------------------------ header alternative
const ALT = join(HERE, "alternatives/header-auth");
const altManifest = checkManifest(ALT, "header-auth", { expectVariables: true });
checkMcp(ALT, "header-auth", altManifest, { expectHeaders: true });
if (manifest && altManifest) {
  const comparable = (value) => JSON.stringify({ ...value, variables: undefined, description: undefined });
  report.check(comparable(manifest) === comparable(altManifest), "header-auth.in-sync", "alternative manifest matches the shipped one apart from variables and description");
}

// --------------------------------------------------------- marketplace.json
const marketplacePath = join(REPO_ROOT, ".cursor-plugin/marketplace.json");
if (report.check(exists(marketplacePath), "marketplace.file", ".cursor-plugin/marketplace.json at the repository root")) {
  const marketplace = readJson(marketplacePath);
  report.check(NAME_RULE.test(marketplace.name ?? "") && nonEmpty(marketplace.owner?.name) && Array.isArray(marketplace.plugins), "marketplace.fields", "name, owner.name and plugins present");
  const names = marketplace.plugins.map((plugin) => plugin.name);
  report.check(new Set(names).size === names.length, "marketplace.unique", "plugin names are unique");
  for (const entry of marketplace.plugins) {
    const source = typeof entry.source === "string" ? entry.source : entry.source?.path;
    const sourceDir = join(REPO_ROOT, source ?? "");
    report.check(relativePath(source) && exists(join(sourceDir, ".cursor-plugin/plugin.json")), `marketplace.${entry.name}.source`, `${entry.name}: source ${source} has .cursor-plugin/plugin.json`);
    if (exists(join(sourceDir, ".cursor-plugin/plugin.json"))) report.check(readJson(join(sourceDir, ".cursor-plugin/plugin.json")).name === entry.name, `marketplace.${entry.name}.name`, `${entry.name}: entry name matches the plugin manifest`);
  }
  report.check(Buffer.byteLength(readText(marketplacePath)) <= 10 * 1024 * 1024, "marketplace.size", "manifest <= 10 MB");
}
report.check(exists(join(REPO_ROOT, "LICENSE")) && /Apache License\s+Version 2\.0/.test(readText(join(REPO_ROOT, "LICENSE"))), "repo.license", "repository LICENSE is Apache-2.0 (open source, permissive)");

report.exit();
