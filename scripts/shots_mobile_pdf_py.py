import json, os, sys, time
from playwright.sync_api import sync_playwright

ROOT = r"C:\Users\hp\Downloads\Review chatbot files without wasting credits\aitam-chatbot"
BASE = "https://aitam-chatbot.vercel.app/"
SHOTS = os.path.join(ROOT, "docs", "screenshots")
result = {"steps": {}, "pageErrors": []}
PDF_URL = "https://sashi299.github.io/aitam-qp-data/papers/qp_10e906b532a34ac9/paper.pdf"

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
    browser = pw.chromium.launch(args=["--enable-features=PdfOopif"])

    # ---------- original PDF (viewer via commit; tolerate download abort) ----------
    pp = browser.new_page(viewport={"width": 1280, "height": 900})
    try:
        pp.goto(PDF_URL, wait_until="commit", timeout=60000)
    except Exception as e:
        result["steps"]["pdf_goto_note"] = str(e)[:160]
    pp.wait_for_timeout(6000)
    result["steps"]["pdf_url_now"] = pp.url
    pp.screenshot(path=os.path.join(SHOTS, "original-pdf-desktop.png"))
    result["steps"]["original_pdf"] = os.path.getsize(os.path.join(SHOTS, "original-pdf-desktop.png"))
    print("shot original-pdf-desktop.png", result["steps"]["original_pdf"], "url", pp.url, flush=True)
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
result["ok"] = bool(s.get("mobile_papers_after_clarify", 0) > 0 and s.get("mobile_no_overflow")
                    and s.get("mobile_syllabus") and s.get("original_pdf", 0) > 10000)
print(json.dumps(result, indent=2, ensure_ascii=False))
with open(os.path.join(ROOT, "reports", "shots3.json"), "w", encoding="utf-8") as f:
    json.dump(result, f, indent=2, ensure_ascii=False)
sys.exit(0 if result["ok"] else 1)
