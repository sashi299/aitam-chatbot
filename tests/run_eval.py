"""
Evaluation runner for AITAM chatbot.
Calls local or deployed /.netlify/functions/chat endpoint on tests/questions.json.
Usage:
  python tests/run_eval.py
  python tests/run_eval.py --category core
  python tests/run_eval.py --url http://localhost:8888/.netlify/functions/chat --save eval_before.json
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

URL_DEFAULT = os.environ.get("CHAT_URL", "http://localhost:8888/.netlify/functions/chat")
QUESTIONS_PATH = os.path.join(os.path.dirname(__file__), "questions.json")


def has_telugu_script(text):
    return bool(re.search(r"[\u0C00-\u0C7F]", text))


def has_non_latin_indic(text):
    return bool(re.search(r"[\u0900-\u0DFF]", text))


def has_source_url(text):
    return bool(re.search(r"https?://\S+", text))


def has_tanglish_cues(text):
    return bool(
        re.search(
            r"\b(lo|ki|tho|nundi|ela|entha|undi|unnayi|untundi|avunu|avnu|mariyu|gurinchi|kosam|cheppandi|jarigayi|vachayi|ila|chala|ledu|kuda|ante|vunnayi|unnaya|chestharu|ivvadam)\b",
            text,
            re.I,
        )
    )


def check_language(expected_lang, reply):
    has_te = has_telugu_script(reply)
    if expected_lang == "te":
        return has_te
    if expected_lang == "en":
        return (not has_non_latin_indic(reply)) and (not has_tanglish_cues(reply))
    if expected_lang == "tanglish":
        return (not has_non_latin_indic(reply)) and has_tanglish_cues(reply)
    return True


def call_chat(url, question, client_ip="10.0.0.1", retries=3):
    body = json.dumps({"messages": [{"role": "user", "content": question}]}).encode("utf-8")
    for attempt in range(retries):
        req = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json", "X-Forwarded-For": client_ip},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                return resp.status, data.get("reply", "")
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="replace")
            if e.code in (429, 500, 503) and attempt < retries - 1:
                time.sleep(6 * (attempt + 1))
                continue
            return e.code, f"HTTP {e.code}: {err_body}"
        except Exception as e:
            if attempt < retries - 1:
                time.sleep(2)
                continue
            return 0, f"ERROR: {e}"
    return 0, "ERROR: retries exhausted"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=URL_DEFAULT)
    parser.add_argument("--category", choices=["core", "recent", "all"], default="all")
    parser.add_argument("--delay", type=float, default=0.5)
    parser.add_argument("--save", default="")
    args = parser.parse_args()

    with open(QUESTIONS_PATH, "r", encoding="utf-8") as f:
        questions = json.load(f)

    if args.category != "all":
        questions = [q for q in questions if q.get("category") == args.category]

    results = []
    passed_heur = 0
    src_count = 0
    lang_ok_count = 0

    for idx, q in enumerate(questions, 1):
        qid = q["id"]
        status, reply = call_chat(args.url, q["question"], client_ip=f"10.0.{(idx // 20) + 1}.{(idx % 20) + 1}")
        src_ok = has_source_url(reply)
        lang_ok = check_language(q["lang"], reply)
        expect_any = q.get("expect_any") or []
        kw_ok = True if not expect_any else any(k.lower() in reply.lower() for k in expect_any)
        # Out-of-scope Q15 may not have a source URL
        ok = (status == 200) and kw_ok and lang_ok and (src_ok or qid == 15)

        if src_ok:
            src_count += 1
        if lang_ok:
            lang_ok_count += 1
        if ok:
            passed_heur += 1

        print(f"\n[{idx}/{len(questions)}] ID={qid} ({q['category']}/{q['lang']}) | status={status} | source={src_ok} | lang_ok={lang_ok} | kw_ok={kw_ok} | PASS={ok}")
        print(f"Q: {q['question']}")
        print(f"A: {reply}")

        results.append({
            "id": qid,
            "category": q["category"],
            "lang": q["lang"],
            "question": q["question"],
            "reply": reply,
            "status": status,
            "source_returned": src_ok,
            "lang_ok": lang_ok,
            "kw_ok": kw_ok,
            "pass": ok,
        })
        if args.delay > 0 and idx < len(questions):
            time.sleep(args.delay)

    total = len(results)
    core_res = [r for r in results if r["category"] == "core"]
    recent_res = [r for r in results if r["category"] == "recent"]
    print("\n" + "=" * 60)
    print(f"OVERALL: {passed_heur}/{total} passed heuristic checks | Source URL: {src_count}/{total} | Lang OK: {lang_ok_count}/{total}")
    if core_res:
        print(f"CORE (30): {sum(r['pass'] for r in core_res)}/{len(core_res)}")
    if recent_res:
        print(f"RECENT (10): {sum(r['pass'] for r in recent_res)}/{len(recent_res)}")

    if args.save:
        with open(args.save, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
        print(f"Saved results -> {args.save}")

    sys.exit(0 if passed_heur >= int(total * 0.85) else 1)


if __name__ == "__main__":
    main()
