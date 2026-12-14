#!/usr/bin/env node
"use strict";

// Mobile layout smoke test using Playwright.
//
//   node scripts/dev_server.js
//   node scripts/mobile_check.js [--port 8888]
//
// Opens the local demo at 360x800, opens the chat launcher, asks a question,
// checks for horizontal overflow and a visible reply, then saves
// docs/screenshots/mobile-360.png.
//
// If Playwright is not installed:
//   - SKIP_MOBILE=1  -> prints a skip message and exits 0
//   - otherwise      -> prints install instructions and exits 1

const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SCREENSHOT_DIR = path.join(REPO_ROOT, "docs", "screenshots");
const SCREENSHOT_FILE = path.join(SCREENSHOT_DIR, "mobile-360.png");
const QUESTION = "What is the B.Tech CSE fee structure for 2026-27?";
const MAX_SCROLL_WIDTH = 370;

function parsePort(argv) {
  let port = Number(process.env.PORT) || 8888;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--port") port = Number(argv[++i]);
    else if (argv[i].startsWith("--port=")) port = Number(argv[i].slice("--port=".length));
  }
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 8888;
}

const PORT = parsePort(process.argv);
const BASE_URL = `http://127.0.0.1:${PORT}/`;

function skipRequested() {
  return process.env.SKIP_MOBILE === "1";
}

function printPlaywrightSkip(reason) {
  console.log(`SKIP mobile check: ${reason}`);
  console.log("Install Playwright locally and its Chromium browser, then retry:");
  console.log("  npm install --no-save playwright");
  console.log("  npx playwright install chromium");
  console.log("Set SKIP_MOBILE=1 to allow CI to skip this check.");
}

let playwright;
try {
  playwright = require("playwright");
} catch (_) {
  printPlaywrightSkip("the 'playwright' module is not installed (or not resolvable from this repo).");
  process.exit(skipRequested() ? 0 : 1);
}

async function firstVisibleFrom(page, locator, deadline) {
  let count = 0;
  try {
    count = await locator.count();
  } catch (_) {
    return null;
  }
  for (let i = 0; i < count; i++) {
    const item = locator.nth(i);
    if (await item.isVisible().catch(() => false)) return item;
  }
  return null;
}

async function firstVisible(page, selectors, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  do {
    for (const selector of selectors) {
      const found = await firstVisibleFrom(page, page.locator(selector), deadline);
      if (found) return found;
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(150);
  } while (Date.now() < deadline);
  return null;
}

// Playwright's locators pierce open shadow roots (the widget uses Shadow DOM);
// document.querySelectorAll inside page.evaluate does not, so wait via locators.
async function waitForReply(page, selectors, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const selector of selectors) {
      const locator = page.locator(selector);
      let count = 0;
      try {
        count = await locator.count();
      } catch (_) {
        continue;
      }
      if (!count) continue;
      const last = locator.nth(count - 1);
      if (!(await last.isVisible().catch(() => false))) continue;
      const typingCount = await last.locator(".aw-typing, .typing").count().catch(() => 0);
      if (typingCount > 0) continue;
      const text = await last.innerText().catch(() => "");
      if (text && text.trim()) return last;
    }
    await page.waitForTimeout(300);
  }
  return null;
}

async function main() {
  let serverUp = false;
  try {
    await fetch(BASE_URL, { signal: AbortSignal.timeout(3000) });
    serverUp = true;
  } catch (_) {
    serverUp = false;
  }
  if (!serverUp) {
    console.error(`FAIL: no dev server at ${BASE_URL}. Start it with: node scripts/dev_server.js --port ${PORT}`);
    process.exitCode = 1;
    return;
  }

  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    if (/Executable doesn't exist|browser.*not found|install/i.test(message)) {
      printPlaywrightSkip(`Chromium browser is not installed (${message.split("\n")[0]}).`);
    } else {
      console.error(`FAIL: could not launch Chromium: ${message.split("\n")[0]}`);
    }
    process.exitCode = skipRequested() ? 0 : 1;
    return;
  }

  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
    deviceScaleFactor: 1,
    hasTouch: true,
  });
  const page = await context.newPage();

  try {
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });

    const launcherSelectors = [
      "[data-aitam-chat-launcher]",
      ".aw-fab",
      'button[aria-label="Open chat" i]',
      '[aria-label*="chat" i]',
      '[data-testid="chat-launcher"]',
    ];
    let launcher = await firstVisible(page, launcherSelectors, 5000);
    if (!launcher) {
      // Fall back to accessible role/text, but still require visibility.
      const roleLauncher = page.getByRole("button", { name: /chat|ask|assistant|help|సహాయం/i });
      const textLauncher = page
        .locator("button, a, [role='button']")
        .filter({ hasText: /chat|ask|assistant|help|సహాయం/i });
      const deadline = Date.now() + 5000;
      while (!launcher && Date.now() < deadline) {
        launcher =
          (await firstVisibleFrom(page, roleLauncher, deadline)) ||
          (await firstVisibleFrom(page, textLauncher, deadline));
        if (!launcher) await page.waitForTimeout(150);
      }
    }
    if (!launcher) {
      throw new Error("chat launcher not found ([data-aitam-chat-launcher], .aw-fab, or a chat button)");
    }

    await launcher.click();
    const inputSelectors = [
      "[data-aitam-chat-input]",
      "#aitam-chat-input",
      ".aw-panel .aw-input",
      ".panel .input",
      ".aw-input",
      '.aw-panel input[aria-label="Your question"]',
      '.aw-panel input[placeholder*="Ask" i]',
      ".aw-panel textarea",
      ".panel textarea",
      "textarea",
      ".aw-panel input[type='text']",
      'input[type="text"]',
    ];
    const input = await firstVisible(page, inputSelectors, 10000);
    if (!input) throw new Error("chat input not found after opening the launcher");

    await input.fill(QUESTION);
    await input.press("Enter");
    await page.waitForTimeout(300);

    // Some implementations only submit via the send button.
    const stillFilled = await input.inputValue().catch(() => "");
    if (stillFilled.trim()) {
      const sendSelectors = [
        "[data-aitam-chat-send]",
        ".aw-send",
        ".send",
        'button[aria-label*="send" i]',
        'button[type="submit"]',
        'button:has-text("Send")',
      ];
      const send = await firstVisible(page, sendSelectors, 3000);
      if (send) await send.click();
    }

    const botSelectors = [
      ".msg.bot",
      ".aw-bot",
      ".log .msg.bot",
      ".aw-log .aw-bot",
      '[data-aitam-chat-reply]',
      '[data-role="assistant"]',
    ];
    const reply = await waitForReply(page, botSelectors, 60000);
    if (!reply) throw new Error("assistant reply did not arrive (or is still typing)");

    await reply.scrollIntoViewIfNeeded().catch(() => {});
    const visible = await reply.isVisible().catch(() => false);
    if (!visible) throw new Error("assistant reply is not visible");

    const viewport = page.viewportSize() || { width: 360, height: 800 };
    const box = await reply.boundingBox();
    if (box && (box.y >= viewport.height || box.y + box.height <= 0)) {
      throw new Error("assistant reply is outside the visible viewport");
    }

    const replyText = (await reply.innerText().catch(() => "")).trim();
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));

    if (metrics.scrollWidth > MAX_SCROLL_WIDTH) {
      throw new Error(
        `horizontal overflow: documentElement.scrollWidth=${metrics.scrollWidth} (max ${MAX_SCROLL_WIDTH})`
      );
    }
    if (!replyText) throw new Error("assistant reply text is empty");

    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: SCREENSHOT_FILE });

    console.log(`PASS: mobile 360x800 layout`);
    console.log(`  scrollWidth: ${metrics.scrollWidth} (max ${MAX_SCROLL_WIDTH})`);
    console.log(`  viewport: ${viewport.width}x${viewport.height}`);
    console.log(`  reply: ${replyText.replace(/\s+/g, " ").slice(0, 120)}`);
    console.log(`  screenshot: ${SCREENSHOT_FILE}`);
    process.exitCode = 0;
  } catch (err) {
    console.error(`FAIL: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error(`FAIL: ${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
});
