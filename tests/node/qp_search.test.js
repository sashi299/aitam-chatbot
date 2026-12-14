const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isQuestionPaperQuery,
  looksLikeQpShorthand,
  extractQpFilters,
  buildQpClarification,
  buildExamContext,
} = require("../../netlify/functions/lib/qp-search");

test("recognizes English, Telugu, and Tanglish QP intents", () => {
  assert.equal(isQuestionPaperQuery("Give me CSE 2023-24 2nd year 1st semester papers"), true);
  assert.equal(isQuestionPaperQuery("CSD 3rd year previous question papers ivvu"), true);
  assert.equal(isQuestionPaperQuery("పాత ప్రశ్నాపత్రాలు కావాలి"), true);
  assert.equal(isQuestionPaperQuery("What is the hostel fee?"), false);
});

test("extracts filters accurately across natural student prompts", () => {
  const f1 = extractQpFilters("Give me CSE 2023-24 2nd year 1st semester papers.");
  assert.equal(f1.branch, "CSE");
  assert.equal(f1.academicYear, "2023-24");
  assert.equal(f1.studentYear, "II");
  assert.equal(f1.semester, "I");

  const f2 = extractQpFilters("AITAM ECE 2018-19 mid papers");
  assert.equal(f2.branch, "ECE");
  assert.equal(f2.academicYear, "2018-19");
  assert.equal(f2.examType, "Mid");

  const f3 = extractQpFilters("Display all pages of ECE Mid-II question paper");
  assert.equal(f3.branch, "ECE");
  assert.equal(f3.examType, "Mid-II");

  const f4 = extractQpFilters("2025 MBA 1st semester question papers");
  assert.equal(f4.programme, "MBA");
  assert.equal(f4.academicYear, "2025");
  assert.equal(f4.semester, "I");

  const f5 = extractQpFilters("B.Tech all branches 2-2 previous papers");
  assert.equal(f5.programme, "B.Tech");
  assert.equal(f5.studentYear, "II");
  assert.equal(f5.semester, "II");

  const f6 = extractQpFilters("Give me CSD 2nd year 1st semester DBMS previous paper");
  assert.equal(f6.branch, "CSD");
  assert.equal(f6.studentYear, "II");
  assert.equal(f6.semester, "I");
  assert.match(f6.subject, /dbms/i);

  const f7 = extractQpFilters("AR25 MFCS question papers");
  assert.equal(f7.regulation, "AR25");
  assert.match(f7.subject, /mfcs/i);

  const f8 = extractQpFilters("2024 supplementary papers for Mechanical");
  assert.equal(f8.branch, "MECH");
  assert.equal(f8.academicYear, "2024");
  assert.equal(f8.examType, "Supplementary");
});

test("bare paper requests and shorthand searches are QP intents", () => {
  assert.equal(isQuestionPaperQuery("Maths paper kavali"), true);
  assert.equal(isQuestionPaperQuery("All Python papers"), true);
  assert.equal(isQuestionPaperQuery("I want to present a research paper"), false);
  assert.equal(looksLikeQpShorthand("2024 DBMS CSE 2-1"), true);
  assert.equal(looksLikeQpShorthand("CSE 1st year syllabus"), false);
  assert.equal(looksLikeQpShorthand("CSD 2-1 subjects"), false);
  assert.equal(looksLikeQpShorthand("What is the hostel fee?"), false);
});

test("residual subject extraction ignores syllabus/Tanglish filler words", () => {
  assert.equal(extractQpFilters("CSE 1st year syllabus").subject, "");
  assert.equal(extractQpFilters("CSD 2-1 subjects").subject, "");
  assert.equal(extractQpFilters("What is the subject code for DBMS?").subject, "DBMS");
  const follow = extractQpFilters("Inka 2023 vi chupinchu", "2024 DBMS CSE 2-1");
  assert.equal(follow.branch, "CSE");
  assert.equal(follow.academicYear, "2023");
  assert.match(follow.subject, /dbms/i);
});

test("broad paper request clarifies branch from catalogue counts", () => {
  const clar = buildQpClarification("2024 old papers", "", null);
  assert.ok(clar, "expected a clarification");
  assert.match(clar.question, /branch/i);
  assert.ok(clar.buttons.length >= 3);
  assert.ok(clar.buttons.every((b) => !b.label.includes("/")));
  assert.ok(clar.buttons.some((b) => /2024/.test(b.value)));
  // Specific requests never clarify.
  assert.equal(buildQpClarification("DBMS question paper", "", null), null);
  assert.equal(buildQpClarification("CSE 2-1 papers", "", null), null);
});

test("multi-turn follow-up inherits the previous paper search", async () => {
  const ctx = await buildExamContext("Inka 2023 vi chupinchu", "2024 DBMS CSE 2-1");
  assert.ok(ctx.filters, "follow-up should keep filters");
  assert.equal(ctx.filters.branch, "CSE");
  assert.equal(ctx.filters.academicYear.startsWith("2023"), true);
});
