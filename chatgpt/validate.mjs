#!/usr/bin/env node
// Validates the ChatGPT plugin package (chatgpt/plugin) against the OpenAI
// plugin directory's documented constraints, and optionally the built ZIP.
//
//   node chatgpt/validate.mjs                 package checks
//   node chatgpt/validate.mjs --final         also require final-submission fields (demo video URL, release notes)
//   node chatgpt/validate.mjs --zip PATH      also check a built upload ZIP
//
// Sources (fetched 2026-10-08):
//   https://developers.openai.com/plugins/deploy/submission
//   https://developers.openai.com/plugins/deploy/submission-errors
//   https://developers.openai.com/plugins/build/plugins
//   https://developers.openai.com/plugins/plugin-guidelines
//   https://agent-plugins.org/schemas/1.0.0/plugin.schema.json and mcp.schema.json
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KNOWN_WORDS,
  MCP_URL,
  Report,
  checkHttpsUrl,
  checkIcon,
  checkSkill,
  contrast,
  exists,
  isOneLine,
  length,
  listFiles,
  loadCatalog,
  nonEmpty,
  readJson,
  readText,
} from "../shared/lib/checks.mjs";
import { readZip } from "../shared/lib/zip.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(HERE, "plugin");
const args = process.argv.slice(2);
const FINAL = args.includes("--final");
const zipIndex = args.indexOf("--zip");
const ZIP = zipIndex >= 0 ? args[zipIndex + 1] : null;

const CATEGORIES = ["Productivity", "Creativity", "Developer Tools", "Business & Operations", "Data & Analytics", "Communication", "Education & Research", "Security", "Finance", "Healthcare", "Travel", "Entertainment", "Other"];
const ROOT_KEYS = ["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"];
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const report = new Report(`ChatGPT plugin package${FINAL ? " (final submission)" : ""}`);
const catalog = loadCatalog();
const toolNames = new Set(catalog.tools.map((tool) => tool.name));

// ------------------------------------------------------------------ files
const files = listFiles(PLUGIN);
report.check(files.includes("plugin.json"), "files.manifest", "root plugin.json (Agent Plugins layout)");
report.check(files.includes("mcp.json"), "files.mcp", "root mcp.json with the remote MCP server");
const forbidden = files.filter((file) => /(^|\/)\.app\.json$|(^|\/)\.mcp\.json$|^hooks\/|^\.codex-plugin\/|^\.claude-plugin\/|^\.agent-plugin\//.test(file));
report.check(forbidden.length === 0, "files.forbidden", "no .app.json, .mcp.json, hooks or generated manifests", `forbidden files: ${forbidden.join(", ")}`);
const unexpected = files.filter((file) => !/^(plugin\.json|mcp\.json|assets\/[^/]+\.(png|svg|jpe?g|webp)|skills\/[a-z0-9-]+\/SKILL\.md|skills\/[a-z0-9-]+\/agents\/openai\.yaml)$/.test(file));
report.check(unexpected.length === 0, "files.allowlist", `${files.length} files, all expected (manifest, mcp.json, assets, skills)`, `unexpected files: ${unexpected.join(", ")}`);
const hidden = files.filter((file) => file.split("/").some((segment) => segment.startsWith(".")));
report.check(hidden.length === 0, "files.hidden", "no hidden files or folders", `hidden: ${hidden.join(", ")}`);

// ------------------------------------------------------------- manifest
// With --zip, the manifest inside the archive is the one checked (build.sh may inject the demo video URL);
// it must otherwise equal the source manifest.
const sourceManifest = readJson(join(PLUGIN, "plugin.json"));
const zipEntries = ZIP ? readZip(readFileSync(ZIP)) : null;
const zipManifestEntry = zipEntries?.find((entry) => entry.name === "plugin.json");
const manifest = zipManifestEntry ? JSON.parse(zipManifestEntry.data().toString("utf8")) : sourceManifest;
if (zipManifestEntry) {
  const strip = (value) => {
    const copy = structuredClone(value);
    if (copy.extensions?.["com.openai"]?.review) delete copy.extensions["com.openai"].review.demo_recording_url;
    return JSON.stringify(copy);
  };
  report.check(strip(manifest) === strip(sourceManifest), "zip.manifest-matches-source", "archived plugin.json equals the source (apart from the injected demo video URL)");
}
const extraRoot = Object.keys(manifest).filter((key) => !ROOT_KEYS.includes(key));
report.check(extraRoot.length === 0, "manifest.keys", "root keys allowed by the Agent Plugins schema", `keys not in the schema: ${extraRoot.join(", ")}`);
report.check(manifest.$schema === "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "manifest.$schema", "Agent Plugins 1.0.0 schema id");
report.check(
  typeof manifest.name === "string" && length(manifest.name) <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(manifest.name),
  "manifest.name",
  `name "${manifest.name}": lowercase letters/numbers/single hyphens, <= 64`,
);
report.check(typeof manifest.version === "string" && SEMVER.test(manifest.version) && manifest.version.length <= 64, "manifest.version", `version ${manifest.version} is semver`);
report.check(nonEmpty(manifest.description) && length(manifest.description) <= 1024, "manifest.description", `description ${length(manifest.description ?? "")}/1024 chars (stricter of the 1024 and 4000 limits)`);
const author = manifest.author ?? {};
report.check(nonEmpty(author.name) && length(author.name) <= 120, "manifest.author.name", `author.name "${author.name}" <= 120`);
if (author.email !== undefined) report.check(nonEmpty(author.email) && length(author.email) <= 320, "manifest.author.email", "author.email <= 320");
if (author.url !== undefined) {
  const problem = checkHttpsUrl(author.url, { maxLength: 2048 });
  report.check(!problem, "manifest.author.url", `author.url ${author.url}`, `author.url: ${problem}`);
}
if (manifest.homepage !== undefined) {
  const problem = checkHttpsUrl(manifest.homepage, { maxLength: 2048 });
  report.check(!problem, "manifest.homepage", `homepage ${manifest.homepage}`, `homepage: ${problem}`);
}

const openai = manifest.extensions?.["com.openai"] ?? {};
report.check(Object.keys(manifest.extensions ?? {}).every((key) => key === "com.openai"), "manifest.extensions", "only the com.openai extension namespace");
report.check(openai.apps === undefined && openai.hooks === undefined, "openai.no-apps-hooks", "no app references or lifecycle hooks (not submittable)");
const serialized = JSON.stringify(manifest);
report.check(!/"(test_credentials|reviewer_instructions)"/.test(serialized), "openai.no-review-secrets", "no test_credentials / reviewer_instructions in the ZIP (they go in the Review details form)");

// ---------------------------------------------------------------- listing
const ui = openai.interface ?? {};
const text = (key, max, { oneLine = true } = {}) => {
  const value = ui[key];
  const ok = nonEmpty(value) && length(value) <= max && (!oneLine || isOneLine(value));
  report.check(ok, `interface.${key}`, `${key} ${length(value ?? "")}/${max} chars${oneLine ? ", one line" : ""}`);
  return value ?? "";
};
const displayName = text("displayName", 30);
text("shortDescription", 30);
const longDescription = text("longDescription", 4000, { oneLine: false });
text("developerName", 80);
report.check(!/\b(mcp|mcp server|plugin|app)\s*$/i.test(displayName), "interface.displayName.naming", `"${displayName}" does not end in MCP / MCP Server / Plugin`);
report.check(!/\b(best|official|#1)\b/i.test(`${displayName} ${ui.shortDescription}`), "interface.naming.superlatives", "no 'best' / 'official' wording in name or subtitle");
const pricingWords = /\b(price|pricing|priced|plan|plans|subscription|subscribe now|upgrade|free trial|discount|promo|\$\d|pro plan|premium)\b/i;
report.check(!pricingWords.test(longDescription) && !pricingWords.test(ui.shortDescription ?? ""), "interface.no-pricing", "listing copy mentions no pricing, plans, upgrades or promotions");
report.check(CATEGORIES.includes(ui.category), "interface.category", `category "${ui.category}" is a supported dashboard category`);
const capabilities = ui.capabilities ?? [];
report.check(Array.isArray(capabilities) && capabilities.length <= 20 && capabilities.every((item) => nonEmpty(item) && isOneLine(item) && length(item) <= 120), "interface.capabilities", `${capabilities.length} capabilities, each one line <= 120`);
for (const key of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) {
  const problem = checkHttpsUrl(ui[key], { maxLength: 1024 });
  report.check(!problem, `interface.${key}`, `${key} ${ui[key]}`, `${key}: ${problem}`);
}
const hosts = new Set(["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"].map((key) => (ui[key] ? new URL(ui[key]).hostname.replace(/^www\./, "") : "")));
report.check(hosts.size === 1, "interface.same-publisher", "website, support, privacy and terms are on the same publisher domain");
const prompts = Array.isArray(ui.defaultPrompt) ? ui.defaultPrompt : ui.defaultPrompt ? [ui.defaultPrompt] : [];
report.check(prompts.length >= 1 && prompts.length <= 3, "interface.defaultPrompt.count", `${prompts.length} starter prompts (max 3)`);
prompts.forEach((prompt, index) => {
  report.check(nonEmpty(prompt) && isOneLine(prompt) && length(prompt) <= 128, `interface.defaultPrompt[${index}]`, `${length(prompt)}/128 chars, one line`);
  report.check(!/@\w/.test(prompt), `interface.defaultPrompt[${index}].mention`, "no @mentions");
});
const normalized = prompts.map((prompt) => prompt.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
report.check(new Set(normalized).size === normalized.length, "interface.defaultPrompt.unique", "starter prompts are unique after normalization");
for (const [key, against, label] of [["brandColor", "#FFFFFF", "white"], ["brandColorDark", "#212121", "#212121"]]) {
  if (ui[key] === undefined) continue;
  const valid = /^#[0-9A-Fa-f]{6}$/.test(ui[key]);
  const ratio = valid ? contrast(ui[key], against) : 0;
  report.check(valid && ratio >= 2, `interface.${key}`, `${ui[key]} contrast ${ratio.toFixed(2)}:1 against ${label} (>= 2:1)`);
}
for (const key of ["logo", "composerIcon", "logoDark", "composerIconDark"]) {
  const value = ui[key];
  if (value === undefined) {
    if (key === "logo" || key === "composerIcon") report.fail(`interface.${key}`, `${key} is required`);
    continue;
  }
  if (!report.check(typeof value === "string" && value.startsWith("./") && !value.includes(".."), `interface.${key}.path`, `${key} path ${value} is ./-relative inside the package`)) continue;
  const icon = checkIcon(join(PLUGIN, value));
  report.check(!icon.error, `interface.${key}.image`, `${key}: ${icon.width}x${icon.height}, ${icon.bytes} bytes, square, 48..4096, <= 5 MiB`, `${key}: ${icon.error}`);
}
report.check(ui.screenshots === undefined, "interface.screenshots", "no screenshots: the server returns no custom UI, and screenshots are only allowed with UI templates");

// ---------------------------------------------------------- onboarding skill
const skillDirs = [...new Set(files.filter((file) => file.startsWith("skills/")).map((file) => file.split("/")[1]))];
for (const name of skillDirs) checkSkill(report, join(PLUGIN, "skills", name), { idPrefix: `skill.${name}`, pluginName: manifest.name });
if (openai.onboardingSkill !== undefined) {
  report.check(
    typeof openai.onboardingSkill === "string" && openai.onboardingSkill.startsWith("./") && exists(join(PLUGIN, openai.onboardingSkill)) && openai.onboardingSkill.endsWith("/SKILL.md"),
    "openai.onboardingSkill",
    `onboardingSkill ${openai.onboardingSkill} points at a packaged SKILL.md`,
  );
  const skillText = readText(join(PLUGIN, openai.onboardingSkill));
  // Backticked snake_case words are either tool names or documented field names.
  const fields = new Set([...catalog.tools.flatMap((tool) => tool.input.properties), ...KNOWN_WORDS]);
  const mentioned = [...new Set([...skillText.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((match) => match[1]))];
  const unknown = mentioned.filter((name) => !toolNames.has(name) && !fields.has(name));
  report.check(unknown.length === 0, "skill.tool-names", `the onboarding skill names ${mentioned.filter((name) => toolNames.has(name)).length} tools, all served by the MCP server`, `unknown names in skill: ${unknown.join(", ")}`);
  const unhandled = catalog.events.filter((event) => !skillText.includes(`\`${event.name}\``));
  report.check(unhandled.length === 0, "skill.events", `the onboarding skill subscribes to all ${catalog.events.length} server events`, `events missing from the skill: ${unhandled.map((event) => event.name).join(", ")}`);
  const unexplained = catalog.scopes.filter((scope) => !skillText.includes(`\`${scope.scope}\``));
  report.check(unexplained.length === 0, "skill.scopes", `the onboarding skill explains all ${catalog.scopes.length} permissions`, `scopes missing from the skill: ${unexplained.map((scope) => scope.scope).join(", ")}`);
}

// ------------------------------------------------------------------ review
const review = openai.review ?? {};
const positive = review.test_cases?.positive ?? [];
const negative = review.test_cases?.negative ?? [];
report.check(positive.length === 5, "review.positive.count", `${positive.length} positive test cases (exactly 5 required for initial MCP review)`);
report.check(negative.length === 3, "review.negative.count", `${negative.length} negative test cases (exactly 3 required)`);
const triggered = new Set();
positive.forEach((testCase, index) => {
  const id = `review.positive[${index}]`;
  report.check(nonEmpty(testCase.description) && length(testCase.description) <= 4000, `${id}.description`, `description ${length(testCase.description ?? "")}/4000`);
  report.check(nonEmpty(testCase.prompt), `${id}.prompt`, "prompt present");
  report.check(nonEmpty(testCase.expected_behavior), `${id}.expected_behavior`, "expected_behavior present");
  const names = Array.isArray(testCase.tools_triggered) ? testCase.tools_triggered : String(testCase.tools_triggered ?? "").split(/\s*,\s*/).filter(Boolean);
  const unknown = names.filter((name) => !toolNames.has(name));
  report.check(names.length > 0 && unknown.length === 0, `${id}.tools_triggered`, `tools_triggered: ${names.join(", ")} (all served by the MCP server)`, `unknown tools: ${unknown.join(", ") || "(none listed)"}`);
  names.forEach((name) => triggered.add(name));
  for (const key of ["file_attachment_urls", "expected_output_url"]) if (testCase[key] !== undefined) report.warn(`${id}.${key}`, `${key} is set; make sure it is reviewer-accessible`);
});
negative.forEach((testCase, index) => {
  const id = `review.negative[${index}]`;
  report.check(nonEmpty(testCase.description) && nonEmpty(testCase.prompt), id, "description and prompt present");
});
const allPrompts = [...positive, ...negative].map((testCase) => testCase.prompt?.toLowerCase().trim());
report.check(new Set(allPrompts).size === allPrompts.length, "review.prompts.unique", "test case prompts are unique");
report.check(typeof review.commerce === "boolean", "review.commerce", `commerce declared (${review.commerce})`);
report.check(review.commerce !== true || nonEmpty(review.commerce_description), "review.commerce_description", "commerce_description explains the declaration");
if (review.demo_recording_url === undefined) {
  if (FINAL) report.fail("review.demo_recording_url", "required for MCP review: build with DEMO_RECORDING_URL=https://... ./chatgpt/build.sh");
  else report.warn("review.demo_recording_url", "not set in source; build.sh injects DEMO_RECORDING_URL (required at final submission)");
} else {
  const problem = checkHttpsUrl(review.demo_recording_url, { maxLength: 2048 });
  report.check(!problem, "review.demo_recording_url", `demo video ${review.demo_recording_url}`, `demo_recording_url: ${problem}`);
}

// ----------------------------------------------------------- publication
const publication = openai.publication ?? {};
if (publication.countries !== undefined) {
  report.check(Array.isArray(publication.countries) && publication.countries.every((code) => /^[A-Z]{2}$/.test(code)), "publication.countries", publication.countries.length ? `countries ${publication.countries.join(", ")}` : "countries [] (no restriction)");
}
if (FINAL || publication.release_notes !== undefined) report.check(nonEmpty(publication.release_notes), "publication.release_notes", "release notes present (required at final submission)");
for (const [locale, entry] of Object.entries(publication.translations ?? {})) {
  report.check((entry.subtitle === undefined || (isOneLine(entry.subtitle) && length(entry.subtitle) <= 30)) && (entry.description === undefined || length(entry.description) <= 4000), `publication.translations.${locale}`, "translation lengths");
}

// ---------------------------------------------------------------- mcp.json
const mcp = readJson(join(PLUGIN, "mcp.json"));
report.check(mcp.$schema === "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", "mcp.$schema", "Agent Plugins MCP schema id");
report.check(Object.keys(mcp).every((key) => key === "$schema" || key === "mcpServers"), "mcp.keys", "only $schema and mcpServers");
const servers = Object.entries(mcp.mcpServers ?? {});
report.check(servers.length === 1, "mcp.single-server", `${servers.length} MCP server (exactly one per plugin)`);
for (const [name, server] of servers) {
  report.check(/\S/.test(name), "mcp.server.name", `server name "${name}"`);
  report.check(server.type === "streamable-http", "mcp.server.type", `transport ${server.type}`);
  report.check(Object.keys(server).every((key) => ["type", "url"].includes(key)), "mcp.server.no-headers", "no headers: ChatGPT uses OAuth and cannot present custom API keys");
  let url = null;
  try {
    url = new URL(server.url);
  } catch {
    // reported below
  }
  report.check(url && url.protocol === "https:" && url.hostname === "api.robertoagent.com" && url.port === "" && !url.username && !url.search && !url.hash, "mcp.server.origin", `origin ${url?.origin} (permanent: scheme https, host api.robertoagent.com, default port)`);
  report.check(server.url === MCP_URL, "mcp.server.url", `url ${server.url}`);
}

// ------------------------------------------------------------------- ZIP
if (ZIP) {
  const buffer = readFileSync(ZIP);
  report.check(buffer.length <= 100 * 1024 * 1024, "zip.size", `${buffer.length} bytes compressed (<= 100 MB)`);
  const entries = zipEntries;
  report.check(entries.length > 0 && entries.length <= 5000, "zip.entries", `${entries.length} entries (<= 5000)`);
  const total = entries.reduce((sum, entry) => sum + entry.size, 0);
  report.check(total <= 512 * 1024 * 1024, "zip.extracted", `${total} bytes extracted (<= 512 MiB)`);
  const badPaths = entries.filter((entry) => !entry.name || entry.name !== entry.name.trim() || entry.name.includes("\\") || entry.name.startsWith("/") || entry.name.split("/").some((segment) => segment === ".." || segment === "") || entry.name.split("/").length > 20);
  report.check(badPaths.length === 0, "zip.paths", "every path is relative, '/'-separated, no '..', no empty segments, <= 20 segments", `bad paths: ${badPaths.map((entry) => entry.name).join(", ")}`);
  const names = entries.map((entry) => entry.name);
  report.check(names.includes("plugin.json") && names.includes("mcp.json"), "zip.root", "plugin.json and mcp.json at the archive root (single plugin root)");
  report.check(JSON.stringify([...names].sort()) === JSON.stringify(files), "zip.matches-source", "archive contains exactly the package files", `archive: ${names.join(", ")}`);
}

report.exit();
