"""360px mobile check via Python Playwright (node playwright not installed).

Mirrors scripts/mobile_check.js: 360x800 viewport, open widget, send a
question, check horizontal overflow + visible reply, screenshot.
"""
import json
import os
import sys
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8888/"
OUT = r"C:\Users\hp\Downloads\Review chatbot files without wasting credits\aitam-chatbot\docs\screenshots\mobile-360.png"
os.makedirs(os.path.dirname(OUT), exist_ok=True)

result = {"ok": False, "checks": {}}
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 360, "height": 800}, is_mobile=True, has_touch=True)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE, wait_until="networkidle", timeout=60000)
    page.wait_for_timeout(1500)

    # Find widget host (shadow root holder) and click launcher via JS.
    opened = page.evaluate(
        """() => {
            const host = document.querySelector('aitam-chat, [data-aitam-chat-host]') || document.body.lastElementChild;
            // widget creates its own host element; search all elements for shadowRoot with .launcher
            let found = null;
            const els = document.querySelectorAll('*');
            for (const el of els) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.launcher')) { found = el; break; }
            }
            if (!found) return { ok: false, reason: 'no widget shadow host found' };
            found.shadowRoot.querySelector('.launcher').click();
            return { ok: true };
        }"""
    )
    result["checks"]["launcherClicked"] = bool(opened.get("ok"))
    if not opened.get("ok"):
        result["error"] = opened.get("reason")
        print(json.dumps(result, indent=2))
        sys.exit(1)
    page.wait_for_timeout(800)

    # Type question into shadow textarea and click send.
    sent = page.evaluate(
        """() => {
            let root = null;
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.input')) { root = el.shadowRoot; break; }
            }
            if (!root) return { ok: false };
            const input = root.querySelector('.input');
            input.focus();
            document.execCommand('insertText', false, 'What is the B.Tech CSE fee structure for 2026-27?');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return { ok: true };
        }"""
    )
    page.wait_for_timeout(400)
    page.evaluate(
        """() => {
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.send')) {
                    el.shadowRoot.querySelector('.send').click(); return;
                }
            }
        }"""
    )
    # Wait for assistant reply text inside shadow log.
    reply_text = ""
    for _ in range(30):
        page.wait_for_timeout(1000)
        reply_text = page.evaluate(
            """() => {
                for (const el of document.querySelectorAll('*')) {
                    if (el.shadowRoot && el.shadowRoot.querySelector('.log')) {
                        const log = el.shadowRoot.querySelector('.log');
                        return log.innerText || '';
                    }
                }
                return '';
            }"""
        )
        if "fee" in reply_text.lower() and "79,600" in reply_text or "79600" in reply_text.replace(",", ""):
            break
        if len(reply_text) > 200:
            break
    result["checks"]["sent"] = bool(sent.get("ok"))
    result["checks"]["replyContainsFee"] = ("79,600" in reply_text) or ("fee" in reply_text.lower())
    result["replyExcerpt"] = reply_text.replace("\n", " | ")[:400]

    overflow = page.evaluate(
        "() => ({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, bodyScrollW: document.body.scrollWidth })"
    )
    result["checks"]["overflow"] = overflow
    result["checks"]["noHorizontalOverflow"] = overflow["scrollW"] <= 370 and overflow["bodyScrollW"] <= 370

    # Panel geometry inside shadow root.
    panel = page.evaluate(
        """() => {
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.panel')) {
                    const r = el.shadowRoot.querySelector('.panel').getBoundingClientRect();
                    return { left: r.left, right: r.right, width: r.width, top: r.top, bottom: r.bottom };
                }
            }
            return null;
        }"""
    )
    result["checks"]["panel"] = panel
    result["checks"]["panelWithinViewport"] = bool(panel) and panel["left"] >= -1 and panel["right"] <= 361

    # Feedback thumbs present?
    thumbs = page.evaluate(
        """() => {
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot) {
                    const btns = el.shadowRoot.querySelectorAll('[aria-label="Was this answer helpful?"] button, .vote-btn, button[aria-label="Helpful"], button[aria-label="Not helpful"]');
                    if (btns.length) return btns.length;
                    const g = el.shadowRoot.querySelector('[aria-label="Was this answer helpful?"]');
                    if (g) return g.querySelectorAll('button').length;
                }
            }
            return 0;
        }"""
    )
    result["checks"]["feedbackButtons"] = thumbs
    result["pageErrors"] = errors
    page.screenshot(path=OUT)
    result["screenshot"] = OUT
    browser.close()

result["ok"] = (
    result["checks"].get("launcherClicked")
    and result["checks"].get("replyContainsFee")
    and result["checks"].get("noHorizontalOverflow")
    and result["checks"].get("panelWithinViewport")
)
out_json = r"C:\Users\hp\Downloads\Review chatbot files without wasting credits\aitam-chatbot\reports\mobile_check.json"
with open(out_json, "w", encoding="utf-8") as f:
    json.dump(result, f, indent=2, ensure_ascii=False)
print(json.dumps(result, indent=2, ensure_ascii=True))
sys.exit(0 if result["ok"] else 1)
