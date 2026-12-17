"""Repair paper branch labels in data/catalogue.json from the printed headers.

The catalogue was generated with an older classifier that dropped the
college's specialisation tokens in paper headers: "CSE(DS)" / bare "DS"
(CSD) and "CSE(AIML)" / bare "AIML" (CSM) inside "(Common to ...)" clauses
were lost, so e.g. CSD students' DBMS / Computer Networks / Discrete
Mathematics papers were labelled CSM-only or CSE/CSM/IT and never reached
CSD searches even though the papers sit in the official zips.

This script re-classifies every catalogued paper span with the fixed
worker.classifier, using the span's own printed header as truth, and
updates only branch / branches / title (and a clean all-caps subject name
when the stored one is a body-text fragment). Paper ids are text hashes
that exclude branch, so asset URLs do not change. Idempotent: a second
run reports zero changes.

Usage:
  python scripts/repair_paper_branches.py [--apply] [--cache-dir DIR]
                                           [--catalogue PATH] [--report PATH]
Without --apply it is a dry run.
"""
from __future__ import annotations

import argparse
import collections
import json
import os
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from worker.classifier import classify_document  # noqa: E402


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def branch_set(value) -> tuple:
    if not value or value == "unknown":
        return ()
    return tuple(sorted(str(value).upper().split("/")))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--catalogue", default="data/catalogue.json")
    ap.add_argument("--cache-dir", default=str(Path(tempfile.gettempdir()) / "aitam-qp-cache"))
    ap.add_argument("--report", default="reports/paper_branch_repair.json")
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    root = Path(__file__).resolve().parent.parent
    catalogue_path = (root / args.catalogue) if not Path(args.catalogue).is_absolute() else Path(args.catalogue)
    cache_dir = Path(args.cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)

    catalogue = load_json(catalogue_path)
    papers = catalogue.get("papers", [])
    archives = {a.get("filename"): a for a in catalogue.get("archives", [])}
    print(f"papers={len(papers)} archives={len(archives)} cache={cache_dir}")

    # Download every zip archive once (the two .rar archives contributed no
    # papers to the catalogue and are skipped with a warning if referenced).
    zip_paths = {}
    for fname, a in archives.items():
        if not str(fname).lower().endswith(".zip"):
            refs = sum(1 for p in papers if p.get("archiveFilename") == fname)
            print(f"skip non-zip archive {fname} (catalogued papers referencing it: {refs})")
            continue
        dest = cache_dir / fname
        if not dest.exists() or dest.stat().st_size == 0:
            url = a.get("url") or ""
            print(f"download {fname} from {url}")
            urllib.request.urlretrieve(url, dest)
        zip_paths[fname] = dest

    by_archive = collections.defaultdict(list)
    for p in papers:
        by_archive[p.get("archiveFilename")].append(p)

    changes = []
    problems = []
    member_text_cache: dict = {}

    def span_text(zip_path: Path, member: str, start1: int, end1: int):
        key = (str(zip_path), member)
        if key not in member_text_cache:
            with zipfile.ZipFile(zip_path) as zf:
                names = {n.replace("\\", "/"): n for n in zf.namelist()}
                actual = names.get(member)
                if actual is None:
                    base = member.rsplit("/", 1)[-1]
                    cands = [n for n in names if n.endswith("/" + base)]
                    if len(cands) != 1:
                        raise KeyError(f"member not found uniquely: {member} ({len(cands)} candidates)")
                    actual = names[cands[0]]
                data = zf.read(actual)
            doc = pymupdf.open(stream=data, filetype="pdf")
            try:
                member_text_cache[key] = [doc.load_page(i).get_text("text") or "" for i in range(doc.page_count)]
            finally:
                doc.close()
        pages = member_text_cache[key]
        return "\n".join(pages[max(0, start1 - 1): max(start1, end1)])

    for fname, plist in sorted(by_archive.items()):
        if fname not in zip_paths:
            problems.append({"archive": fname, "reason": "archive_not_available", "papers": len(plist)})
            continue
        a = archives.get(fname, {})
        hint = " ".join(str(x) for x in (a.get("regulation"), a.get("exam"), a.get("branch")) if x)
        for p in plist:
            source_pdf = str(p.get("sourcePdf") or "")
            member = source_pdf.split("/", 1)[1] if "/" in source_pdf else source_pdf
            try:
                text = span_text(
                    zip_paths[fname], member,
                    int(p.get("sourcePageNumberStart") or 1),
                    int(p.get("sourcePageNumberEnd") or 1),
                )
            except Exception as e:  # noqa: BLE001
                problems.append({"id": p.get("id"), "archive": fname, "reason": f"span_read_failed: {e}"})
                continue
            meta = classify_document(
                text, p.get("originalFilename") or "", p.get("sourceUrl") or "",
                source_pdf, hint, 0.95,
            )
            if meta.doc_kind != "question_paper":
                problems.append({"id": p.get("id"), "archive": fname, "reason": f"reclassified doc_kind={meta.doc_kind}"})
                continue
            new_branch = (meta.branch or "").strip()
            if not new_branch or new_branch == "unknown":
                problems.append({"id": p.get("id"), "archive": fname, "reason": "branch_still_unknown"})
                continue
            old_branch = str(p.get("branch") or "")
            new_subject = p.get("subjectName")
            # Only replace a missing/garbled stored subject with the clean
            # all-caps printed subject. A stored all-caps name is trusted
            # (classifier fallbacks can otherwise substitute date strings
            # like "03-11-2021" or dash-only variants).
            import re as _re

            def _clean_subject(value) -> bool:
                if not value or not (3 <= len(str(value)) <= 90):
                    return False
                v = str(value)
                return (
                    v.upper() == v
                    and sum(ch.isalpha() for ch in v) >= 5
                    and not _re.match(r"^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$", v.strip())
                )

            if _clean_subject(meta.subject_name) and not _clean_subject(new_subject):
                new_subject = meta.subject_name
            branch_changed = branch_set(old_branch) != branch_set(new_branch)
            subject_changed = new_subject != p.get("subjectName")
            if not branch_changed and not subject_changed:
                continue
            record = {
                "id": p.get("id"),
                "subjectCode": p.get("subjectCode"),
                "oldBranch": old_branch,
                "newBranch": new_branch,
                "oldSubject": p.get("subjectName"),
                "newSubject": new_subject,
                "archive": fname,
                "examDate": p.get("examDate"),
                "studentYear": p.get("studentYear"),
                "semester": p.get("semester"),
            }
            changes.append(record)
            if args.apply:
                order = ["CSE", "CSM", "CSD", "CSC", "IT", "ECE", "EEE", "MECH", "CIVIL"]
                tokens = [t for t in new_branch.split("/") if t]
                tokens.sort(key=lambda t: order.index(t) if t in order else len(order))
                ordered_branch = "/".join(tokens) if tokens else new_branch
                p["branch"] = ordered_branch
                p["branches"] = [] if ordered_branch == "ALL" else ordered_branch.split("/")
                p["subjectName"] = new_subject
                parts = [p.get("subjectCode"), new_subject, ordered_branch, p.get("regulation")]
                p["title"] = " - ".join(str(x) for x in parts if x)
                p["classificationStatus"] = meta.status
                p["classificationConfidence"] = meta.confidence
                p["reviewNotes"] = meta.conflict_notes
        print(f"{fname}: papers={len(plist)} changes_so_far={len(changes)} problems={len(problems)}")

    # Session-identity collisions after the repair (informational; the
    # runtime dedupe already collapses same-session renderings).
    def identity(p):
        raw_set = str(p.get("set") or "").strip().upper().replace("SET", "").strip(" -_")
        raw_set = {"I": "1", "II": "2", "III": "3", "IV": "4", "V": "5"}.get(raw_set, raw_set)
        branches = p.get("branches") if isinstance(p.get("branches"), list) else []
        bkey = "/".join(sorted(str(b).upper() for b in branches)) or str(p.get("branch") or "").upper()
        return (
            str(p.get("programme") or "").upper(), str(p.get("subjectCode") or p.get("subjectName") or "").upper(),
            bkey, str(p.get("academicYear") or "").upper(), str(p.get("regulation") or "").upper(),
            str(p.get("studentYear") or "").upper(), str(p.get("semester") or "").upper(),
            str(p.get("examType") or "").upper(), str(p.get("examDate") or "").upper(), raw_set,
        )

    groups = collections.defaultdict(list)
    for p in papers:
        groups[identity(p)].append(p.get("id"))
    collisions = [
        {"identity": list(k), "ids": v} for k, v in groups.items() if len(v) > 1
    ]

    gain_csd = [c for c in changes if "CSD" in branch_set(c["newBranch"]) and "CSD" not in branch_set(c["oldBranch"])]
    report = {
        "apply": args.apply,
        "papers": len(papers),
        "changes": len(changes),
        "gainedCsd": len(gain_csd),
        "problems": problems,
        "identityCollisions": collisions,
        "changeList": changes,
    }
    report_path = (root / args.report) if not Path(args.report).is_absolute() else Path(args.report)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"changes={len(changes)} gainedCsd={len(gain_csd)} problems={len(problems)} collisions={len(collisions)}")
    print(f"report={report_path}")

    if args.apply and changes:
        # Keep classification tallies in stats consistent with the papers.
        stats = catalogue.setdefault("stats", {})
        classification = stats.setdefault("classification", {})
        classification["byBranch"] = dict(collections.Counter(str(p.get("branch")) for p in papers))
        classification["byStatus"] = dict(collections.Counter(str(p.get("classificationStatus")) for p in papers))
        tmp = catalogue_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(catalogue, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, catalogue_path)
        print(f"catalogue updated: {catalogue_path}")
    elif args.apply:
        print("no changes; catalogue untouched")
    else:
        print("dry run only; pass --apply to write the catalogue")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
