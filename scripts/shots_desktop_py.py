"""Genuine current screenshots against LIVE production widget."""
import json, os, sys, time
from playwright.sync_api import sync_playwright

ROOT = r"C:\Users\hp\Downloads\Review chatbot files without wasting credits\aitam-chatbot"
BASE = "https://aitam-chatbot.vercel.app/"
SHOTS = os.path.join(ROOT, "docs", "screenshots")
os.makedirs(SHOTS, exist_ok=True)
result = {"steps": {}, "pageErrors": []}

def shadow_eval(page, expr, arg=None):
    return page.evaluate(
        """(arg) => {
            let root = null;
            for (const el of document.querySelectorAll('*')) {
                if (el.shadowRoot && el.shadowRoot.querySelector('.log')) { root = el.shadowRoot; break; }
            }
            if (!root) return null;
            %s
        }""" % expr, arg)

def open_widget(page):
    page.goto(BASE, wait_until="networkidle", timeout=90000)
    page.wait_for_timeout(1500)
    clicked = shadow_eval(page, "return {ok: !!root.querySelector('.launcher') && (root.querySelector('.launcher').click(), true)};")
    page.wait_for_timeout(1000)
    return bool(clicked and clicked.get("ok"))

def send(page, q):
    shadow_eval(page, """const input = root.querySelector('.input'); if (!input) return {ok:false};
       input.focus(); document.execCommand('insertText', false, arg);
       input.dispatchEvent(new Event('input', {bubbles:true})); return {ok:true};""", q)
    page.wait_for_timeout(400)
    shadow_eval(page, "const b = root.querySelector('.send'); if (b) b.click(); return {ok: !!b};")

def wait_for(page, expr, timeout=150, arg=None):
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

def log_has(page, needle):
    return wait_for(page, "const t=(root.querySelector('.log')||{}).innerText||''; return t.includes(arg) ? 1 : 0;", timeout=180, arg=needle)

def shot(page, name):
    page.wait_for_timeout(1200)
    p = os.path.join(SHOTS, name)
    page.screenshot(path=p)
    result["steps"][name] = os.path.getsize(p)
    print("shot", name, result["steps"][name], flush=True)

with sync_playwright() as pw:
    browser = pw.chromium.launch()

    # ---------- desktop ----------
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.on("pageerror", lambda e: result["pageErrors"].append(str(e)))
    result["steps"]["desktop_launcher"] = open_widget(page)

    send(page, "all 4 years CSE syllabus")
    result["steps"]["syllabus_answer"] = bool(log_has(page, "Subjects for CSE all years") or log_has(page, "I Year I Semester"))
    shot(page, "syllabus-all-years-desktop.png")

    send(page, "MFCS papers")
    cards = wait_for(page, "return root.querySelectorAll('.paper-card').length || 0;", timeout=150)
    result["steps"]["paper_cards"] = int(cards or 0)
    shot(page, "question-papers-desktop.png")

    pdf_url = shadow_eval(page, """const a = root.querySelector('.paper-card a[href$=".pdf"], .paper-card a[href*="paper.pdf"]');
       return a ? a.href : null;""")
    result["steps"]["paper_pdf_url"] = pdf_url

    thumb = wait_for(page, "const b = root.querySelector('.paper-thumb-btn'); if (b) { b.click(); return 1; } return 0;", timeout=30)
    viewer = wait_for(page, """const v = root.querySelector('.paper-viewer'); const img = root.querySelector('.pv-img');
       return (v && img && img.naturalWidth > 0) ? {ok:true, w: img.naturalWidth, counter: (root.querySelector('.pv-count')||{}).textContent} : 0;""", timeout=60)
    result["steps"]["viewer"] = viewer if isinstance(viewer, dict) else bool(viewer)
    shot(page, "paper-viewer-desktop.png")
    shadow_eval(page, "const c = root.querySelector('.pv-close'); if (c) c.click(); return {ok: !!c};")

    send(page, "maa college lo courses enti?")
    result["steps"]["courses_answer"] = bool(log_has(page, "360") or log_has(page, "CSE"))
    shot(page, "general-courses-tanglish-desktop.png")

    send(page, "eligible avvalante entha percentage")
    result["steps"]["eligibility_answer"] = bool(log_has(page, "50%") or log_has(page, "EAPCET"))
    shot(page, "eligibility-tanglish-desktop.png")
    page.close()

    # ---------- original PDF tab ----------
    if pdf_url:
        pp = browser.new_page(viewport={"width": 1280, "height": 900})
        pp.goto(pdf_url, wait_until="load", timeout=120000)
        pp.wait_for_timeout(4000)
        pp.screenshot(path=os.path.join(SHOTS, "original-pdf-desktop.png"))
        result["steps"]["original_pdf"] = os.path.getsize(os.path.join(SHOTS, "original-pdf-desktop.png"))
        print("shot original-pdf-desktop.png", result["steps"]["original_pdf"], flush=True)
        pp.close()

    # ---------- mobile 360 ----------
    m = browser.new_page(viewport={"width": 360, "height": 800}, is_mobile=True, has_touch=True)
    m.on("pageerror", lambda e: result["pageErrors"].append(str(e)))
    result["steps"]["mobile_launcher"] = open_widget(m)
    send(m, "2024 old papers")
    clar = wait_for(m, """const btns=[...root.querySelectorAll('.clarify-btns button')];
       return btns.length ? btns.map(b=>b.textContent.trim()) : 0;""", timeout=120)
    result["steps"]["mobile_clarify"] = clar if isinstance(clar, list) else []
    shot(m, "clarify-papers-360.png")
    clicked = shadow_eval(m, """const btns=[...root.querySelectorAll('.clarify-btns button')];
       const b=btns.find(x=>(x.textContent||'').trim()==='CSE'); if(b){b.click();return {ok:true}} return {ok:false};""")
    result["steps"]["mobile_clarify_click"] = bool(clicked and clicked.get("ok"))
    cards2 = wait_for(m, "return root.querySelectorAll('.paper-card').length || 0;", timeout=150)
    result["steps"]["mobile_papers_after_clarify"] = int(cards2 or 0)
    overflow = m.evaluate("() => ({sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth})")
    result["steps"]["mobile_no_overflow"] = overflow["sw"] <= 370
    shot(m, "papers-after-clarify-360.png")

    send(m, "all 4 years CSE syllabus")
    result["steps"]["mobile_syllabus"] = bool(log_has(m, "Subjects for CSE all years") or log_has(m, "I Year I Semester"))
    shot(m, "syllabus-all-years-360.png")
    m.close()
    browser.close()

s = result["steps"]
result["ok"] = bool(s.get("desktop_launcher") and s.get("paper_cards", 0) > 0 and s.get("viewer")
                    and s.get("syllabus_answer") and s.get("courses_answer") and s.get("eligibility_answer")
                    and s.get("original_pdf", 0) > 10000 and s.get("mobile_papers_after_clarify", 0) > 0
                    and s.get("mobile_no_overflow") and s.get("mobile_syllabus"))
print(json.dumps(result, indent=2, ensure_ascii=False))
with open(os.path.join(ROOT, "reports", "shots2.json"), "w", encoding="utf-8") as f:
    json.dump(result, f, indent=2, ensure_ascii=False)
sys.exit(0 if result["ok"] else 1)
