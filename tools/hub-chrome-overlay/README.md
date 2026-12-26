# Central Hub Mineable Blocks Overlay

MIT · Chrome MV3 · Node 22+ · no installs or build step

1. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select `tools/hub-chrome-overlay`.
2. In that folder run `node bridge-server.mjs --dry-run`. For real edits stop it with Ctrl+C and run `HUB_OVERLAY_TOKEN=<16+ char secret> node bridge-server.mjs --target <worktree/services/web>` (or pass `--token <secret>`). Paste the same token into the drawer's **Live token** field. Use an installed, signed-in CLI. Check mode and target at <http://127.0.0.1:3789/health>.
3. Reload the running web app at <http://127.0.0.1:3000> or <http://localhost:3000>. Click the extension toolbar icon to grant screenshot access and open the drawer. **Hub Overlay** also opens it. Pick an element, click **×** to remove it, or draw and choose **Done**. Enter a request and send. Live changes appear through the running dev server’s HMR.

## Operating limits

- Defaults are `--harness codex --target <cwd> --port 3789`. The drawer can override the default with codex, claude or agy. The extension uses port 3789. Alternate ports are for direct bridge clients.
- Only use with trusted local pages and extensions. The bridge listens on IPv4 loopback. Edits require JSON, an allowed dev origin (`http://127.0.0.1:3000` or `http://localhost:3000`, plus an explicit `--extension-id <32-char-id>` if configured), and in live mode a shared secret via `X-Hub-Overlay-Token` (`--token` or `HUB_OVERLAY_TOKEN`, >=16 chars, checked with `timingSafeEqual`). Stop the bridge after use.
- Live mode runs an agent with edit permissions in the target directory. The working directory alone provides no filesystem confinement. Only HOME, PATH, LANG, TMPDIR and USER are forwarded. CLI login must work without inherited API credentials. Review changes and agent responses.
- Page context and the full visible viewport when marked may contain sensitive information. Inspect before sending. Live agents may transmit these to their providers. Codex receives an image attachment. The other CLIs receive the file path and need read access. Dry runs save images and preview arguments without invoking a CLI.
- Drawings stay at viewport coordinates. Avoid scrolling before sending. Resizing clears strokes. Selection and strokes persist across sends until removed or cleared. PNG files remain in `/tmp/hub-overlay-captures` (0700, files 0600) until manually removed. Requests are limited to 15 MiB including base64.
- The content script loads overlay.css into a closed shadow root. Reload the extension and refresh the tab after changing files.
