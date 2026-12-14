import os
from playwright.sync_api import sync_playwright

SHOTS = r"C:\Users\hp\Downloads\Review chatbot files without wasting credits\aitam-chatbot\docs\screenshots"
PDF_URL = "https://sashi299.github.io/aitam-qp-data/papers/qp_10e906b532a34ac9/paper.pdf"
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=False, args=["--window-size=1280,900"])
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    try:
        page.goto(PDF_URL, wait_until="commit", timeout=60000)
    except Exception as e:
        print("goto note:", str(e)[:200])
    page.wait_for_timeout(7000)
    print("url:", page.url, "title:", page.title())
    page.screenshot(path=os.path.join(SHOTS, "original-pdf-desktop.png"))
    print("bytes:", os.path.getsize(os.path.join(SHOTS, "original-pdf-desktop.png")))
    browser.close()
