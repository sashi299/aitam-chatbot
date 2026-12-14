"""Universal genuine-screenshot flows against the LIVE Vercel widget.

Desktop (1280px): "mfcs question paper" -> paper cards -> open page-image
viewer. Mobile (360px): broad "2024 old papers" -> branch clarification ->
click CSE -> paper cards; then syllabus regulation clarification -> AR25
answer. Screenshots land in docs/screenshots/universal-*.png and a JSON
summary in reports/universal_shots.json. No secrets are read or printed.
"""
import json
import os
import sys
import time

from playwright.sync_api import sync_playwright

ROOT = r"C:\Users\hp\Downloads\Review chatbot files without wasting credits\aitam-chatbot"
BASE = "https://aitam-chatbot.vercel.app/"
SHOTS = os.path.join(ROOT, "docs", "screenshots")
os.makedirs(SHOTS, exist_ok=True)


def shadow_eval(page, expr, arg=None):
    return page.evaluate(
        """(arg) => {
            let root = null;
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.log')) { root = el.shadowRoot; break; }
            }
            if (!root) return null;
            %s
        }""" % expr,
        arg,
    )


def open_widget(page):
    page.goto(BASE, wait_until="networkidle", timeout=90000)
    page.wait_for_timeout(1500)
    clicked = shadow_eval(page, "return {ok: !!root.querySelector('.launcher') && (root.querySelector('.launcher').click(), true)};")
    page.wait_for_timeout(1000)
    return bool(clicked and clicked.get("ok"))


def send_question(page, question):
    ok = shadow_eval(
        page,
        """const input = root.querySelector('.input'); if (!input) return {ok:false};
           input.focus(); document.execCommand('insertText', false, arg);
           input.dispatchEvent(new Event('input', {bubbles:true})); return {ok:true};""",
        question,
    )
    page.wait_for_timeout(400)
    shadow_eval(page, "const b = root.querySelector('.send'); if (b) b.click(); return {ok: !!b};")
    return bool(ok and ok.get("ok"))


def wait_for(page, expr, timeout=150, arg=None):
    """Poll a shadow-DOM JS expression until truthy; return last value."""
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            last = shadow_eval(page, expr, arg)
        except Exception:
            last = None
        if last:
            return last
        page.wait_for_timeout(2000)
    return last


def log_text(page):
    return shadow_eval(page, "const l = root.querySelector('.log'); return l ? l.innerText || '' : '';") or ""


def click_button_by_label(page, label):
    return shadow_eval(
        page,
        """const btns = [...root.querySelectorAll('.clarify-btns button, .chips .chip')];
           const b = btns.find(x => (x.textContent||'').trim() === arg);
           if (b) { b.click(); return {ok:true}; } return {ok:false, labels: btns.map(x=>x.textContent.trim())};""",
        label,
    )


def main():
    result = {"base": BASE, "steps": {}, "pageErrors": []}
    with sync_playwright() as pw:
        browser = pw.chromium.launch()

        # ---------- desktop: paper cards + viewer ----------
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.on("pageerror", lambda e: result["pageErrors"].append(str(e)))
        result["steps"]["desktop_launcher"] = open_widget(page)
        send_question(page, "mfcs question paper")
        cards = wait_for(page, "return root.querySelectorAll('.paper-card').length || 0;", timeout=150)
        result["steps"]["desktop_paper_cards"] = int(cards or 0)
        page.wait_for_timeout(2500)
        page.screenshot(path=os.path.join(SHOTS, "universal-desktop-paper-cards.png"))
        thumb = wait_for(page, "const b = root.querySelector('.paper-thumb-btn'); if (b) { b.click(); return 1; } return 0;", timeout=30)
        viewer = wait_for(
            page,
            """const v = root.querySelector('.paper-viewer'); const img = root.querySelector('.pv-img');
               return (v && img && img.naturalWidth > 0) ? {ok:true, w: img.naturalWidth, counter: (root.querySelector('.pv-count')||{}).textContent} : 0;""",
            timeout=60,
        )
        result["steps"]["desktop_viewer"] = viewer if isinstance(viewer, dict) else bool(viewer)
        page.screenshot(path=os.path.join(SHOTS, "universal-desktop-paper-viewer.png"))
        shadow_eval(page, "const c = root.querySelector('.pv-close'); if (c) c.click(); return {ok: !!c};")
        page.close()

        # ---------- mobile: clarify -> papers ----------
        m = browser.new_page(viewport={"width": 360, "height": 800}, is_mobile=True, has_touch=True)
        m.on("pageerror", lambda e: result["pageErrors"].append(str(e)))
        result["steps"]["mobile_launcher"] = open_widget(m)
        send_question(m, "2024 old papers")
        clar = wait_for(
            m,
            """const btns = [...root.querySelectorAll('.clarify-btns button')];
               return btns.length ? btns.map(b => b.textContent.trim()) : 0;""",
            timeout=120,
        )
        result["steps"]["mobile_clarify_buttons"] = clar if isinstance(clar, list) else []
        m.wait_for_timeout(1500)
        m.screenshot(path=os.path.join(SHOTS, "universal-mobile-clarify.png"))
        clicked = click_button_by_label(m, "CSE")
        result["steps"]["mobile_clarify_click_cse"] = bool(clicked and clicked.get("ok"))
        cards2 = wait_for(m, "return root.querySelectorAll('.paper-card').length || 0;", timeout=150)
        result["steps"]["mobile_paper_cards_after_clarify"] = int(cards2 or 0)
        overflow = m.evaluate("() => ({sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth})")
        result["steps"]["mobile_no_overflow"] = overflow["sw"] <= 370
        m.screenshot(path=os.path.join(SHOTS, "universal-mobile-papers-after-clarify.png"))

        # ---------- mobile: syllabus clarify -> answer ----------
        send_question(m, "CSE 1st year syllabus")
        clar2 = wait_for(
            m,
            """const btns = [...root.querySelectorAll('.clarify-btns button')];
               const labels = btns.map(b => b.textContent.trim());
               return labels.includes('AR25') ? labels : 0;""",
            timeout=120,
        )
        result["steps"]["mobile_syllabus_clarify_buttons"] = clar2 if isinstance(clar2, list) else []
        m.screenshot(path=os.path.join(SHOTS, "universal-mobile-syllabus-clarify.png"))
        clicked2 = click_button_by_label(m, "AR25")
        result["steps"]["mobile_syllabus_click_ar25"] = bool(clicked2 and clicked2.get("ok"))
        ans = wait_for(
            m,
            """const t = (root.querySelector('.log')||{}).innerText || '';
               const names = t.includes('Differential Equations and Vector Calculus') && t.includes('Data Structures');
               const coded = t.includes('25BHT101') || t.includes('AR-25_CSE.pdf') || t.includes('AR 25 CSE');
               return (names && coded) ? 1 : 0;""",
            timeout=180,
        )
        result["steps"]["mobile_syllabus_answer_ok"] = bool(ans)
        m.wait_for_timeout(2000)
        m.screenshot(path=os.path.join(SHOTS, "universal-mobile-syllabus-answer.png"))
        m.close()
        browser.close()

    s = result["steps"]
    result["ok"] = bool(
        s.get("desktop_launcher")
        and s.get("desktop_paper_cards", 0) > 0
        and s.get("desktop_viewer")
        and s.get("mobile_launcher")
        and len(s.get("mobile_clarify_buttons") or []) >= 3
        and s.get("mobile_clarify_click_cse")
        and s.get("mobile_paper_cards_after_clarify", 0) > 0
        and s.get("mobile_no_overflow")
        and "AR25" in (s.get("mobile_syllabus_clarify_buttons") or [])
        and s.get("mobile_syllabus_click_ar25")
        and s.get("mobile_syllabus_answer_ok")
    )
    with open(os.path.join(ROOT, "reports", "universal_shots.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2, ensure_ascii=False)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    sys.exit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
