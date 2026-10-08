# Brand assets

`roberto-mark.svg` is the source mark: the Roberto robot (antenna, eyes, mustache) in violet on a dark rounded tile.
It's an original geometric drawing for these listings. `render.sh` renders it with `rsvg-convert`
(librsvg2-tools) and copies the files each package uses.

| File | Size | Used by | Spec (source) |
|---|---|---|---|
| `chatgpt/plugin/assets/logo.png` | 512×512 PNG | ChatGPT `interface.logo` | Square, ≥48×48, ≤4096×4096, ≤5 MiB; PNG, JPEG, WebP or SVG; `./`-relative path (https://developers.openai.com/plugins/deploy/submission-errors) |
| `chatgpt/plugin/assets/composer-icon.png` | 128×128 PNG | ChatGPT `interface.composerIcon` | Same rules |
| `cursor-grok-bot/plugin/assets/logo.svg` (+ `logo.png`) | 512 viewBox | Cursor `logo` (relative path, resolved to raw.githubusercontent.com) | No pixel spec published (https://cursor.com/docs/reference/plugins.md#logos) |
| `meta-muse/assets/icon-512.png`, `icon.svg` | 512×512 | Muse connector icon | "512×512 PNG or SVG" ([Secondary] https://stacktr.ee/blog/muse-connector-platform) |
| `png/roberto-mark-{48,64,128,256,512,1024}.png` | as named | Spares (favicon-size checks, store pages) | n/a |

Brand colors in the ChatGPT manifest: `brandColor` `#7C3AED` (5.70:1 against white) and `brandColorDark` `#A78BFA`
(5.92:1 against `#212121`). Both are above the required 2:1. `chatgpt/validate.mjs` recomputes them.

## Screenshots

None are included. Each platform's rule:

- **ChatGPT:** screenshots are "no longer shown in the Directory" and are allowed **only if the MCP server provides
  custom UI** (`screenshots_not_allowed` otherwise). Roberto's tools return data only, with no UI templates, so the
  manifest has no `screenshots`.
- **Cursor Marketplace:** no screenshot field is documented.
- **Muse:** no screenshot field is documented. "Authorized brand assets" are covered by the icon.
