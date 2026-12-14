"""Phase 1 post-run cleanup: drop smoke-run legacy .doc records that were
extracted before the junk filter existed (high non-alphanumeric ratio).
Run AFTER the main ingestion finishes, then re-run ingest_all_files.py so
those URLs are re-extracted with the junk filter. Atomic rewrite."""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.path.join(ROOT, "data", "crawl", "files.json")


def junk_ratio(text):
    if not text:
        return 0.0
    junk = sum(1 for ch in text if not (ch.isalnum() or ch.isspace()))
    return junk / len(text)


def main():
    with open(PATH, encoding="utf-8") as f:
        records = json.load(f)
    keep, drop = [], []
    for r in records:
        if r.get("extractor") == "legacy-office-strings" and junk_ratio(r.get("text") or "") >= 0.20:
            drop.append(r)
        else:
            keep.append(r)
    tmp = PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(keep, f, ensure_ascii=False, indent=1)
    os.replace(tmp, PATH)
    print(f"dropped {len(drop)} junky legacy records:")
    for r in drop:
        print(" -", r.get("url"))
    print(f"kept {len(keep)} records")


if __name__ == "__main__":
    main()
