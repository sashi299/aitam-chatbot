"""360px mobile flows check via Python Playwright (review point 4).

Spawns the dev server itself (GEMINI_* vars filtered from a local .env into
the child env only; values never printed), opens the widget at 360x800, and
runs five flows in sequence: faculty, courses, principal, exam-paper and
no-answer. Per flow: send question, wait for the reply to grow, verify loose
expected substrings, check horizontal overflow + panel geometry, screenshot.
Outputs docs/screenshots/mobile-360-{flow}.png + reports/mobile_flows.json.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = r"C:\Users\hp\Downloads\Review chatbot files without wasting credits\aitam-chatbot"
PORT = 8898
BASE = f"http://127.0.0.1:{PORT}/"
SHOTS = os.path.join(ROOT, "docs", "screenshots")
os.makedirs(SHOTS, exist_ok=True)


def load_gemini_env():
    extra = {}
    for cand in [
        os.path.join(ROOT, ".env"),
        os.path.join(os.path.dirname(ROOT), ".env"),
        r"C:\Users\hp\Downloads\aitam-chatbot\aitam-chatbot\.env",
    ]:
        if not os.path.exists(cand):
            continue
        with open(cand, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                line = line.strip()
                if "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                if k in ("GEMINI_API_KEY", "GEMINI_API_KEYS", "GEMINI_API_KEY_2", "GEMINI_MODEL") and k not in extra:
                    extra[k] = v.strip().strip('"').strip("'")
        if extra:
            break
    return extra


def wait_ready(proc, timeout=60):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if proc.poll() is not None:
            raise RuntimeError(f"dev server exited early ({proc.returncode})")
        try:
            with urllib.request.urlopen(BASE, timeout=3) as r:
                if r.status == 200:
                    return
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError("dev server not ready")


FLOWS = [
    {"name": "faculty", "question": "ece faculty names", "expect": ["faculty members"]},
    {"name": "courses", "question": "what courses are offered", "expect": ["b.tech"]},
    {"name": "principal", "question": "who is the principal", "expect": ["srinivasa rao"]},
    {"name": "exam-paper", "question": "mfcs question paper", "expect": ["examination cell", "qpdownloads", "examcellpreviousquestionpapers"]},
    {"name": "no-answer", "question": "xyzzy nonsense qq", "expect": ["not available on the college website", "could not find", "not sure how to help", "specify what information"]},
]


def get_log_text(page):
    return page.evaluate(
        """() => {
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.log')) {
                    return el.shadowRoot.querySelector('.log').innerText || '';
                }
            }
            return '';
        }"""
    )


def send_question(page, question):
    page.evaluate(
        """(q) => {
            let root = null;
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.input')) { root = el.shadowRoot; break; }
            }
            if (!root) return false;
            const input = root.querySelector('.input');
            input.focus();
            document.execCommand('insertText', false, q);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
        }""",
        question,
    )
    page.wait_for_timeout(350)
    page.evaluate(
        """() => {
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.send')) {
                    el.shadowRoot.querySelector('.send').click(); return;
                }
            }
        }"""
    )


def main():
    env = dict(os.environ)
    gem = load_gemini_env()
    env.update(gem)
    env.pop("DISABLE_LLM", None)
    env["RATE_LIMIT_MAX"] = "100000"
    proc = subprocess.Popen(
        ["node", os.path.join(ROOT, "scripts", "dev_server.js"), f"--port={PORT}"],
        cwd=ROOT, env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    result = {"ok": False, "geminiVarsLoaded": len(gem), "flows": {}}
    try:
        wait_ready(proc)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page(viewport={"width": 360, "height": 800}, is_mobile=True, has_touch=True)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            # Fresh page load per flow: the widget log's innerText ordering is
            # not a reliable append stream, and a clean load per flow also
            # re-verifies launcher + panel geometry at 360px every time.
            def open_widget():
                page.goto(BASE, wait_until="networkidle", timeout=60000)
                page.wait_for_timeout(1500)
                clicked = page.evaluate(
                    """() => {
                        for (const el of document.querySelectorAll('*')) {
                            if (el.shadowRoot && el.shadowRoot.querySelector('.launcher')) {
                                el.shadowRoot.querySelector('.launcher').click(); return { ok: true };
                            }
                        }
                        return { ok: false };
                    }"""
                )
                page.wait_for_timeout(900)
                return bool(clicked.get("ok"))

            result["launcherClicked"] = open_widget()

            for flow in FLOWS:
                if result["flows"]:
                    result["launcherClicked"] = open_widget() and result["launcherClicked"]
                send_question(page, flow["question"])
                reply = ""
                for _ in range(60):
                    page.wait_for_timeout(1000)
                    text = get_log_text(page)
                    low = text.lower()
                    reply = text
                    # Greeting already contains "previous question papers";
                    # also never stop while the typing indicator is showing.
                    if any(x in low for x in flow["expect"]) and "assistant is typing" not in low:
                        break
                # Let the reply finish appending (streaming/typewriter), then
                # settle on the final log text for the screenshot + excerpt.
                prev_len = -1
                for _ in range(14):
                    page.wait_for_timeout(1500)
                    cur = get_log_text(page)
                    reply = cur
                    if len(cur) == prev_len and "assistant is typing" not in cur.lower():
                        break
                    prev_len = len(cur)
                overflow = page.evaluate(
                    "() => ({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, bodyScrollW: document.body.scrollWidth })"
                )
                panel = page.evaluate(
                    """() => {
                        for (const el of document.querySelectorAll('*')) {
                            if (el.shadowRoot && el.shadowRoot.querySelector('.panel')) {
                                const r = el.shadowRoot.querySelector('.panel').getBoundingClientRect();
                                return { left: r.left, right: r.right, width: r.width };
                            }
                        }
                        return null;
                    }"""
                )
                low = reply.lower()
                hit = any(x in low for x in flow["expect"])
                shot = os.path.join(SHOTS, f"mobile-360-{flow['name']}.png")
                page.screenshot(path=shot)
                result["flows"][flow["name"]] = {
                    "question": flow["question"],
                    "expectHit": hit,
                    "replyExcerpt": reply.replace("\n", " | ")[-420:],
                    "noHorizontalOverflow": overflow["scrollW"] <= 370 and overflow["bodyScrollW"] <= 370,
                    "panel": panel,
                    "panelWithinViewport": bool(panel) and panel["left"] >= -1 and panel["right"] <= 361,
                    "screenshot": shot,
                }
                print(flow["name"], "hit=", hit, "overflow=", result["flows"][flow["name"]]["noHorizontalOverflow"])
            result["pageErrors"] = errors
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()

    result["ok"] = bool(result.get("launcherClicked")) and all(
        f["expectHit"] and f["noHorizontalOverflow"] and f["panelWithinViewport"]
        for f in result["flows"].values()
    ) and len(result["flows"]) == len(FLOWS)
    out_json = os.path.join(ROOT, "reports", "mobile_flows.json")
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2, ensure_ascii=False)
    print(json.dumps({"ok": result["ok"], "flows": {k: v["expectHit"] for k, v in result["flows"].items()}}, indent=2))
    sys.exit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
