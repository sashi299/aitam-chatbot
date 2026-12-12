const test = require("node:test");
const assert = require("node:assert/strict");
const {
  loadCatalogue,
  searchStaticPapers,
  verifiedSubjectMatch,
} = require("../../netlify/functions/lib/static-catalogue");

function normName(p) {
  return String(p.subjectName || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function isGenuineDbms(p) {
  const name = normName(p);
  return (
    /^DATABASE MANAGEMENT SYSTEMS?$/.test(name) ||
    /\bDBMS\b/.test(name) ||
    name === "DATABASE SYSTEMS"
  );
}

function isFos(p) {
  return normName(p) === "FREE OPEN SOURCE SOFTWARE";
}

const DBMS_CODES = ["25CST202", "23CST208", "20CST206", "18CST207"];
const FOS_CODE = "18CST204";

test("published catalogue records pin the named subject-code fixtures", () => {
  const cat = loadCatalogue();
  assert.ok(cat && Array.isArray(cat.papers) && cat.papers.length > 0);

  const byCode = (code) => cat.papers.filter((p) => String(p.subjectCode || "").toUpperCase() === code);

  assert.ok(byCode("23CST208").length >= 1, "AR23 CSE DBMS record 23CST208 should exist");
  assert.ok(byCode("20CST206").length >= 1, "AR20 CSE/CSM DBMS record 20CST206 should exist");
  assert.ok(byCode(FOS_CODE).length >= 1, "AR18 CSE FOS record 18CST204 should exist");

  // These two syllabus codes have no corresponding paper in the currently
  // published archive. The strict expectation is an honest empty result,
  // never a substitute subject.
  assert.equal(byCode("25CST202").length, 0);
  assert.equal(byCode("18CST207").length, 0);
});

test("subject-code search returns only that exact code", () => {
  for (const code of [...DBMS_CODES, FOS_CODE]) {
    const result = searchStaticPapers({ subjectCode: code }, 20);
    assert.equal(result.configured, true);
    assert.ok(
      result.papers.every((p) => String(p.subjectCode || "").toUpperCase() === code),
      `${code} search contaminated by another subject code`
    );
    if (["25CST202", "18CST207"].includes(code)) {
      assert.equal(result.papers.length, 0, `${code} is absent from the published archive`);
      assert.match(result.message || "", new RegExp(`No matching archived ${code} paper found`));
    } else {
      assert.ok(result.papers.length >= 1, `${code} should return its archived papers`);
    }
  }
});

test("DBMS search never returns FOS or unrelated management subjects", () => {
  const scenarios = [
    { subject: "DBMS", branch: "CSE", programme: "B.Tech", regulation: "AR18", studentYear: "II", semester: "I" },
    { subject: "DBMS", branch: "CSE", programme: "B.Tech", regulation: "AR25", studentYear: "II", semester: "I" },
    { subject: "DBMS", branch: "CSE", programme: "B.Tech", regulation: "AR25", studentYear: "II", semester: "II" },
    { subject: "Database Management Systems", branch: "CSE", programme: "B.Tech", regulation: "AR18", studentYear: "II", semester: "I" },
    { subject: "Database Management System", branch: "CSE", programme: "B.Tech", regulation: "AR25" },
  ];

  for (const q of scenarios) {
    const result = searchStaticPapers(q, 20);
    assert.ok(result.papers.every(isGenuineDbms), `DBMS query returned a non-DBMS paper: ${JSON.stringify(q)}`);
    assert.ok(result.papers.every((p) => p.subjectCode !== FOS_CODE), "DBMS search must never return 18CST204/FOS");
    assert.ok(result.papers.every((p) => !isFos(p)), "DBMS search must never return Free Open Source Software");
  }
});

test("unavailable AR25 DBMS semester filters return no exact match or genuine DBMS alternatives only", () => {
  for (const semester of ["I", "II"]) {
    const result = searchStaticPapers(
      { subject: "DBMS", branch: "CSE", programme: "B.Tech", regulation: "AR25", studentYear: "II", semester },
      20
    );
    assert.equal(result.exactCount, 0);
    assert.ok(result.alternativeCount >= 1, "genuine DBMS alternatives from earlier regulations should remain available");
    assert.ok(result.papers.every(isGenuineDbms));
    assert.ok(result.papers.some((p) => p.subjectCode === "23CST208"));
    assert.ok(result.papers.some((p) => p.subjectCode === "20CST206"));
    assert.ok(result.papers.every((p) => p.subjectCode !== FOS_CODE));
  }
});

test("DBMS subject gate holds across branches", () => {
  for (const branch of ["CSE", "CSD", "CSM", "ECE", "EEE", "IT", "MECH", "CIVIL"]) {
    const result = searchStaticPapers(
      { subject: "DBMS", branch, programme: "B.Tech", regulation: "AR25", studentYear: "II", semester: "I" },
      20
    );
    assert.ok(
      result.papers.every(isGenuineDbms),
      `${branch} DBMS search returned an unrelated subject`
    );
    assert.ok(result.papers.every((p) => !isFos(p) && p.subjectCode !== FOS_CODE));
  }
});

test("existing regulation-specific DBMS records are exact only for their own subject", () => {
  const ar23 = searchStaticPapers(
    { subject: "DBMS", branch: "CSE", programme: "B.Tech", regulation: "AR23", studentYear: "II", semester: "II" },
    20
  );
  assert.ok(ar23.exactCount >= 1);
  assert.ok(ar23.papers.every((p) => p.subjectCode === "23CST208"));

  const ar20 = searchStaticPapers(
    { subject: "DBMS", branch: "CSE", programme: "B.Tech", regulation: "AR20", studentYear: "II", semester: "II" },
    20
  );
  assert.ok(ar20.exactCount >= 1);
  assert.ok(ar20.papers.every((p) => p.subjectCode === "20CST206"));

  const ar25Code = searchStaticPapers({ subject: "DBMS", branch: "CSE", programme: "B.Tech", regulation: "AR25" }, 20);
  assert.equal(ar25Code.exactCount, 0);
  assert.ok(ar25Code.papers.every(isGenuineDbms));
});

test("FOS aliases resolve to 18CST204 and never return DBMS papers", () => {
  for (const subject of ["FOS", "Free Open Source Software", "FREE OPEN SOURCE SOFTWARE"]) {
    const result = searchStaticPapers(
      { subject, branch: "CSE", programme: "B.Tech", regulation: "AR18" },
      20
    );
    assert.ok(result.papers.length >= 1, `${subject} should find the archived FOS paper`);
    assert.ok(result.papers.every(isFos), `${subject} returned a non-FOS paper`);
    assert.ok(result.papers.every((p) => p.subjectCode === FOS_CODE));
    assert.ok(result.papers.every((p) => !DBMS_CODES.includes(p.subjectCode) && !isGenuineDbms(p)));
  }
});

test("Database Systems remains a distinct related title and is not relabelled as DBMS", () => {
  const related = { subjectName: "Database Systems", subjectCode: "RELATED123" };
  const dbms = { subjectName: "Database Management Systems", subjectCode: "23CST208" };

  assert.equal(verifiedSubjectMatch(related, "DBMS", ""), true, "DBMS may surface the related title as an alternative");
  assert.equal(verifiedSubjectMatch(dbms, "Database Systems", ""), false, "literal Database Systems search must not return DBMS papers");
  assert.equal(verifiedSubjectMatch(related, "Database Systems", ""), true);

  const live = searchStaticPapers({ subject: "Database Systems", branch: "CSE", programme: "B.Tech" }, 20);
  assert.ok(live.papers.every((p) => normName(p) === "DATABASE SYSTEMS"));
});

test("page image and PDF URLs belong to the same catalogue document", () => {
  for (const code of ["23CST208", "20CST206", FOS_CODE]) {
    const result = searchStaticPapers({ subjectCode: code }, 5);
    assert.ok(result.papers.length >= 1);
    for (const p of result.papers) {
      assert.ok(p.downloadUrl.includes(`/${p.id}/paper.pdf`), `${code} PDF path/document mismatch`);
      assert.ok(p.pages[0].imageUrl.includes(`/${p.id}/1.webp`), `${code} image path/document mismatch`);
    }
  }
});
