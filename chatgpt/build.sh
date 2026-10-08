#!/bin/sh
# Builds the ChatGPT plugin upload ZIP from chatgpt/plugin, deterministically:
# sorted entries, fixed timestamps and modes, no extra fields. The same
# sources (and DEMO_RECORDING_URL) always give the same bytes and SHA-256.
#
#   ./chatgpt/build.sh                                  package ZIP
#   DEMO_RECORDING_URL=https://... ./chatgpt/build.sh --final
#                                                       final-submission ZIP with the demo video URL injected
#
# Output: chatgpt/dist/roberto-chatgpt-<version>.zip, then validate.mjs checks
# the package and the archive. Requires Node 20+. No other dependencies.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
FINAL=""
for arg in "$@"; do
  case $arg in
    --final) FINAL="--final" ;;
    *) echo "usage: [DEMO_RECORDING_URL=https://...] $0 [--final]" >&2; exit 2 ;;
  esac
done
if [ -n "$FINAL" ] && [ -z "${DEMO_RECORDING_URL:-}" ]; then
  echo "build.sh --final needs DEMO_RECORDING_URL (reviewer-accessible https URL of the demo video)" >&2
  exit 2
fi

ZIP=$(node --input-type=module - "$HERE" "${DEMO_RECORDING_URL:-}" <<'EOF'
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [here, demoUrl] = process.argv.slice(2);
const { listFiles } = await import(pathToFileURL(join(here, "../shared/lib/checks.mjs")).href);
const { writeZip } = await import(pathToFileURL(join(here, "../shared/lib/zip.mjs")).href);
const root = join(here, "plugin");
const manifest = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8"));
const entries = listFiles(root).map((name) => ({ name, data: readFileSync(join(root, name)) }));
if (demoUrl) {
  const url = new URL(demoUrl);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("DEMO_RECORDING_URL must be an https URL without credentials");
  manifest.extensions["com.openai"].review.demo_recording_url = demoUrl;
  const index = entries.findIndex((entry) => entry.name === "plugin.json");
  entries[index] = { name: "plugin.json", data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8") };
}
const bytes = writeZip(entries);
const dist = join(here, "dist");
mkdirSync(dist, { recursive: true });
const out = join(dist, `roberto-chatgpt-${manifest.version}.zip`);
writeFileSync(out, bytes);
writeFileSync(`${out}.sha256`, `${createHash("sha256").update(bytes).digest("hex")}  roberto-chatgpt-${manifest.version}.zip\n`);
process.stderr.write(`built ${out}: ${entries.length} entries, ${bytes.length} bytes\nsha256 ${createHash("sha256").update(bytes).digest("hex")}\n`);
process.stdout.write(out);
EOF
)
node "$HERE/validate.mjs" --zip "$ZIP" $FINAL
