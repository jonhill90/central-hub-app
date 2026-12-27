#!/usr/bin/env node
/**
 * Headless Playwright UI done-gate runner for Agent-Box (Runtime #3, SPEC-0109).
 * Captures Desktop (1440x900) and Mobile (390x844) PNGs with 0600 permissions,
 * attaches console/pageerror/requestfailed/response>=400 listeners before navigation,
 * audits full-screen overlays and horizontal overflow, and guarantees browser.close().
 */
import fs from "node:fs";
import path from "node:path";

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

function usage() {
  return [
    "Usage: agent-box-ui-gate.mjs --url <http(s)-url> [--out-dir <dir>] [--dry-run] [--help]",
    "",
    "Options:",
    "  --url <url>      Target HTTP(S) URL to audit (required unless --dry-run or --help)",
    "  --out-dir <dir>  Directory for 0600 PNG screenshots (default: /tmp/agent-box-ui-gate)",
    "  --dry-run        Validate options and print the execution plan without launching Chromium",
    "  --help           Show this help text and exit 0",
  ].join("\n");
}

function parseArgs(argv) {
  const opts = { url: "", outDir: "/tmp/agent-box-ui-gate", dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--url" && i + 1 < argv.length) {
      opts.url = argv[++i];
    } else if (arg === "--out-dir" && i + 1 < argv.length) {
      opts.outDir = argv[++i];
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

function validateUrl(raw) {
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
  }
  return parsed.toString();
}

async function runGate(opts) {
  const targetUrl = opts.url ? validateUrl(opts.url) : "";
  if (!opts.dryRun && !targetUrl) {
    throw new Error("--url is required when not using --dry-run");
  }

  const plan = {
    mode: opts.dryRun ? "dry-run" : "live",
    url: targetUrl || null,
    outDir: path.resolve(opts.outDir),
    viewports: VIEWPORTS,
    fileMode: "0600",
    checks: ["console", "pageerror", "requestfailed", "response>=400", "fullscreen-overlay", "horizontal-overflow"],
  };

  if (opts.dryRun) {
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }

  fs.mkdirSync(plan.outDir, { recursive: true, mode: 0o700 });
  const { chromium } = await import("playwright");
  let browser;
  const errors = [];
  const screenshots = [];

  try {
    browser = await chromium.launch({ headless: true });
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();

      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`[${vp.name}] console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => {
        errors.push(`[${vp.name}] pageerror: ${err.message}`);
      });
      page.on("requestfailed", (req) => {
        errors.push(`[${vp.name}] requestfailed: ${req.method()} ${req.url()}`);
      });
      page.on("response", (res) => {
        if (res.status() >= 400) errors.push(`[${vp.name}] http ${res.status()}: ${res.url()}`);
      });

      await page.goto(targetUrl, { waitUntil: "networkidle", timeout: 30000 });

      const audit = await page.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const overflowX = document.documentElement.scrollWidth > vw + 1;
        const overlays = [];
        for (const el of document.querySelectorAll("div, section, aside, dialog")) {
          const style = window.getComputedStyle(el);
          if (style.position !== "fixed" && style.position !== "absolute") continue;
          if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width >= vw * 0.9 && rect.height >= vh * 0.9) {
            overlays.push(el.tagName.toLowerCase());
          }
        }
        return { overflowX, overlays };
      });

      if (audit.overflowX) errors.push(`[${vp.name}] horizontal-overflow detected`);
      if (audit.overlays.length > 0) errors.push(`[${vp.name}] fullscreen-overlay detected: ${audit.overlays.join(",")}`);

      const shotPath = path.join(plan.outDir, `${vp.name}.png`);
      await page.screenshot({ path: shotPath, fullPage: false });
      fs.chmodSync(shotPath, 0o600);
      screenshots.push(shotPath);
      await context.close();
    }
  } finally {
    await browser?.close();
  }

  const result = { ok: errors.length === 0, url: targetUrl, screenshots, errors };
  console.log(JSON.stringify(result, null, 2));
  return errors.length === 0 ? 0 : 1;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usage());
    process.exit(0);
  }
  const code = await runGate(opts);
  process.exit(code);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
