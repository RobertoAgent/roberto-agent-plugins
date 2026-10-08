// Shared, dependency-free checks for the three package validators.
// Node 20+. Every check records a result instead of throwing, so one run
// reports every problem at once.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const REPO_ROOT = new URL("../../", import.meta.url).pathname;

/** The one permanent MCP origin. Directories bind a listing to scheme + host + port forever. */
export const MCP_URL = "https://api.robertoagent.com/mcp";
export const MCP_ORIGIN = "https://api.robertoagent.com";

/** Hosts under robertoagent.com that this repository may name. Any other subdomain fails the hygiene scan. */
export const PUBLIC_HOSTS = new Set(["robertoagent.com", "www.robertoagent.com", "api.robertoagent.com", "app.robertoagent.com"]);

export class Report {
  constructor(title) {
    this.title = title;
    this.rows = [];
  }
  pass(id, message) {
    this.rows.push({ level: "PASS", id, message });
  }
  fail(id, message) {
    this.rows.push({ level: "FAIL", id, message });
  }
  warn(id, message) {
    this.rows.push({ level: "WARN", id, message });
  }
  check(condition, id, okMessage, failMessage = okMessage) {
    if (condition) this.pass(id, okMessage);
    else this.fail(id, failMessage);
    return Boolean(condition);
  }
  get failed() {
    return this.rows.filter((row) => row.level === "FAIL").length;
  }
  print() {
    const width = Math.max(...this.rows.map((row) => row.id.length), 10);
    process.stdout.write(`\n${this.title}\n${"=".repeat(this.title.length)}\n`);
    for (const row of this.rows) process.stdout.write(`${row.level.padEnd(4)}  ${row.id.padEnd(width)}  ${row.message}\n`);
    const counts = ["PASS", "WARN", "FAIL"].map((level) => `${this.rows.filter((row) => row.level === level).length} ${level}`).join(", ");
    process.stdout.write(`-- ${counts}\n`);
  }
  exit() {
    this.print();
    process.exitCode = this.failed > 0 ? 1 : 0;
  }
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function readText(path) {
  return readFileSync(path, "utf8");
}

export function exists(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Lists files under dir (relative paths, "/" separators), sorted, skipping .git and build output. */
export function listFiles(dir, { skip = [".git", "node_modules", "dist"] } = {}) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (skip.includes(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(relative(dir, full).split(sep).join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

export const isOneLine = (value) => typeof value === "string" && !/[\r\n]/.test(value);
export const nonEmpty = (value) => typeof value === "string" && value.trim().length > 0;
/** Characters, counted the way people count them (code points). */
export const length = (value) => [...String(value)].length;

/** HTTPS, no embedded credentials, within maxLength. Optionally pins the exact origin. */
export function checkHttpsUrl(value, { maxLength = 2048, origin = null } = {}) {
  if (typeof value !== "string" || value.length === 0) return "missing";
  if (value.length > maxLength) return `longer than ${maxLength} characters`;
  let url;
  try {
    url = new URL(value);
  } catch {
    return "not a URL";
  }
  if (url.protocol !== "https:") return "not https";
  if (url.username || url.password) return "has embedded credentials";
  if (origin && url.origin !== origin) return `origin is ${url.origin}, expected ${origin}`;
  return null;
}

/** PNG width/height from the IHDR chunk. */
export function pngSize(buffer) {
  const signature = "89504e470d0a1a0a";
  if (buffer.subarray(0, 8).toString("hex") !== signature) return null;
  if (buffer.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** SVG size from a numeric viewBox, else numeric width/height (no units or percentages). */
export function svgSize(text) {
  const root = /<svg\b[^>]*>/i.exec(text);
  if (!root) return { error: "root element is not <svg>" };
  const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i").exec(root[0])?.[1];
  const viewBox = attr("viewBox");
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite)) return { width: parts[2], height: parts[3], source: "viewBox" };
    return { error: "viewBox is not numeric" };
  }
  const width = attr("width");
  const height = attr("height");
  if (width && height && /^\d+(\.\d+)?$/.test(width) && /^\d+(\.\d+)?$/.test(height)) return { width: Number(width), height: Number(height), source: "width/height" };
  return { error: "no numeric viewBox or width/height" };
}

/** Checks a square icon file: PNG or SVG, at most 5 MiB, at least minSize, raster at most 4096. */
export function checkIcon(path, { minSize = 48, maxSize = 4096, exact = null } = {}) {
  if (!exists(path)) return { error: "file missing" };
  const bytes = statSync(path).size;
  if (bytes > 5 * 1024 * 1024) return { error: "larger than 5 MiB" };
  const buffer = readFileSync(path);
  let size;
  if (/\.png$/i.test(path)) {
    size = pngSize(buffer);
    if (!size) return { error: "not a decodable PNG (extension/content mismatch?)" };
  } else if (/\.svg$/i.test(path)) {
    size = svgSize(buffer.toString("utf8"));
    if (size.error) return { error: size.error };
  } else {
    return { error: "unsupported format (use PNG or SVG)" };
  }
  if (size.width !== size.height) return { error: `not square (${size.width}x${size.height})` };
  if (size.width < minSize) return { error: `smaller than ${minSize}x${minSize}` };
  if (/\.png$/i.test(path) && size.width > maxSize) return { error: `larger than ${maxSize}x${maxSize}` };
  if (exact && size.width !== exact) return { error: `must be ${exact}x${exact}, is ${size.width}x${size.height}` };
  return { width: size.width, height: size.height, bytes };
}

function luminance(hex) {
  const channel = (offset) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio between two #RRGGBB colors. */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Parses YAML-ish frontmatter (flat `key: value` lines, with indented continuation lines). */
export function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match) return null;
  const fields = {};
  let key = null;
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (pair) {
      key = pair[1];
      fields[key] = pair[2].trim();
    } else if (key && /^\s+\S/.test(line)) {
      fields[key] = `${fields[key]} ${line.trim()}`.trim();
    }
  }
  return { fields, body: match[2] };
}

/** Validates an Agent Skill folder: SKILL.md with name + description (<= 1024) and a non-empty body. */
export function checkSkill(report, dir, { idPrefix, pluginName }) {
  const path = join(dir, "SKILL.md");
  if (!report.check(exists(path), `${idPrefix}.file`, `${relative(REPO_ROOT, path)} exists`)) return null;
  const parsed = frontmatter(readText(path));
  if (!report.check(parsed, `${idPrefix}.frontmatter`, "YAML frontmatter between --- lines")) return null;
  const { name, description } = parsed.fields;
  report.check(nonEmpty(name) && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name), `${idPrefix}.name`, `name "${name}" is lowercase kebab-case`);
  report.check(dir.endsWith(`/${name}`) || dir.endsWith(`${sep}${name}`), `${idPrefix}.dir`, "skill folder name matches the skill name");
  report.check(nonEmpty(description) && length(description) <= 1024, `${idPrefix}.description`, `description present, ${length(description ?? "")}/1024 chars`);
  report.check(parsed.body.trim().length > 0, `${idPrefix}.body`, "instructions are not empty");
  if (pluginName) report.check(length(`${pluginName}:${name}`) <= 64, `${idPrefix}.identity`, `skill identity "${pluginName}:${name}" is at most 64 chars`);
  return parsed;
}

/** Secret-shaped strings that must never be committed. */
export const SECRET_PATTERNS = [
  [/\brbh[or]?_[A-Za-z0-9_-]{16,}/, "Roberto credential"],
  [/\bwhsec_[A-Za-z0-9+/=]{16,}/, "webhook signing secret"],
  [/\bsk[-_](live|test|proj)?[-_]?[A-Za-z0-9]{20,}/, "API secret key"],
  [/\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/, "GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "JWT"],
  [/Bearer\s+(?!\$\{|<|\[)[A-Za-z0-9._~+/-]{24,}/, "literal bearer credential"],
  [/\bcrsr_[A-Za-z0-9]{16,}/, "routine key"],
];

/**
 * Repository hygiene: secrets, email addresses, non-public hosts, ids and local paths.
 * `extraPatterns` adds [RegExp, label] pairs; every match on a line is reported as "<file:line> <label> (<match>)".
 */
export function hygieneScan(report, root, { files = listFiles(root), idPrefix = "hygiene", extraPatterns = [] } = {}) {
  const textual = files.filter((file) => !/\.(png|jpe?g|webp|zip|ico)$/i.test(file));
  const problems = [];
  for (const file of textual) {
    const text = readText(join(root, file));
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      const where = `${file}:${index + 1}`;
      for (const [pattern, label] of SECRET_PATTERNS) if (pattern.test(line)) problems.push(`${where} looks like a ${label}`);
      for (const email of line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []) {
        if (!/noreply\.github\.com$/.test(email)) problems.push(`${where} contains an email address (${email})`);
      }
      for (const host of line.match(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.robertoagent\.com\b/gi) ?? []) {
        if (!PUBLIC_HOSTS.has(host.toLowerCase())) problems.push(`${where} names a non-public host (${host})`);
      }
      for (const host of line.match(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.internal\b/gi) ?? []) problems.push(`${where} names an infrastructure host (${host})`);
      for (const [pattern, label] of extraPatterns) {
        for (const match of line.match(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)) ?? []) problems.push(`${where} ${label} (${match})`);
      }
      if (/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(line)) problems.push(`${where} contains a UUID (internal id?)`);
      if (/\/(home|Users)\/[A-Za-z0-9._-]+\//.test(line)) problems.push(`${where} contains a local filesystem path`);
    });
  }
  if (problems.length === 0) report.pass(`${idPrefix}.scan`, `${textual.length} text files: no secrets, emails, non-public hosts, ids or local paths`);
  for (const problem of problems) report.fail(`${idPrefix}.scan`, problem);
}

/** The tool and event catalog the live server serves (snapshot). */
export function loadCatalog() {
  return readJson(join(REPO_ROOT, "shared/tool-catalog.json"));
}

/** Result fields, statuses and error codes skills may name in backticks besides tool and input names. */
export const KNOWN_WORDS = ["question_revision", "decision", "revision", "job_id", "question_id", "acknowledged_at", "answered_at", "status_reason", "url_host", "signing_secret", "connection_id", "has_more", "choice_label", "needs_user", "awaiting_owner_approval", "invalid_request", "rate_limited", "insufficient_scope", "not_found", "stale_revision"];

/** Muse class from MCP annotations: Read, Write, or Sensitive write (irreversible / outward-facing). */
export function museClass(tool) {
  const a = tool.annotations;
  if (a.readOnlyHint) return "Read";
  if (a.destructiveHint || a.openWorldHint) return "Sensitive write";
  return "Write";
}
