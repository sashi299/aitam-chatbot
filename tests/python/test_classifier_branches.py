"""Branch-segment classification regressions for worker.classifier.

Run:  python tests/python/test_classifier_branches.py
(plain asserts; no pytest dependency)

Covers the printed AITAM header forms that previously lost branches:
"CSE(DS)" / bare "DS" must yield CSD, "CSE(AIML)" / bare "AIML" must yield
CSM (never a separate AIML branch), and plain CSE must survive next to its
specialisations in "(Common to ...)" lists.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from worker.classifier import classify_document  # noqa: E402


def branch_of(header_tail: str) -> str:
    text = (
        "AR23 CODE: 23XXX201 SET-1 ADITYA INSTITUTE OF TECHNOLOGY AND "
        "MANAGEMENT, TEKKALI (AUTONOMOUS) II B.Tech I Semester Regular & "
        f"Supplementary Examinations, November- 2025 SOME SUBJECT {header_tail} "
        "Time: 3 Hours Max Marks: 70"
    )
    return classify_document(text, "paper.pdf", "https://exams.adityatekkali.edu.in/uploads/qp_uploads/x.zip", "", "", 0.95).branch


def main() -> None:
    cases = [
        ("(Common to CSE, CSE(AIML), CSE(DS) & IT Branches)", "CSE/CSM/CSD/IT"),
        ("(Common to CSE(AIML) & CSE (DS) Branches)", "CSM/CSD"),
        ("(Common TO CSE (AIML), CSE(DS) & IT Branches)", "CSM/CSD/IT"),
        ("(COMMON TO CSE & IT & AIML & DS)", "CSE/IT/CSM/CSD"),
        ("(Common TO CSE & IT , CSE (AI&ML) & CSE(DS))", "CSE/IT/CSM/CSD"),
        ("(Common to CSE & IT Branches)", "CSE/IT"),
        ("(Common to CSE, IT & CSE(AI&ML) Branches)", "CSE/IT/CSM"),
        ("(Computer Science and Engineering)", "CSE"),
        ("(Common to all Branches)", "ALL"),
        ("(Electronics and Communication Engineering)", "ECE"),
        ("(CSE(DS & CSE (AIML))", "CSD/CSM"),
    ]
    for header, expected in cases:
        got = branch_of(header)
        assert got == expected, f"{header!r}: got {got!r}, expected {expected!r}"
        assert "AIML" not in got.split("/"), f"AIML must never be its own branch: {got!r}"
        print(f"OK {header} -> {got}")
    # Non-B.Tech programme papers: "Data science" in the question body is
    # subject content, not a CSD audience branch.
    mba_text = (
        "AR22 Code: 22MBA2005 SET-2 ADITYA INSTITUTE OF TECHNOLOGY AND "
        "MANAGEMENT, TEKKALI (AUTONOMOUS) I MBA II Semester Supplementary "
        "Examinations, June,2025 ESSENTIALS OF BUSINESS ANALYTICS "
        "(MASTER OF BUSINESS ADMINISTRATION) Time: 3 Hrs Max. Marks: 60 "
        "1. b) What do you mean by Data science? Describe various applications."
    )
    mba = classify_document(mba_text, "p.pdf", "", "", "", 0.95)
    assert mba.programme == "MBA" and mba.branch == "MBA", f"MBA paper misclassified: {mba.programme}/{mba.branch}"
    print(f"OK MBA header with Data-science body -> {mba.branch}")
    print(f"{len(cases) + 1} classifier branch cases passed")


if __name__ == "__main__":
    main()
