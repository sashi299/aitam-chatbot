const test = require("node:test");
const assert = require("node:assert/strict");
const { validateGroundedReply } = require("../../netlify/functions/lib/pipeline.js");
const T = require("../../netlify/functions/lib/text.js");

// Phase 4 pre-send validation: LLM-produced text may only contain URLs and
// codes that appear in the retrieved context (or retrieved sources).
const CTX =
  "Dr Boddepalli Kiran Kumar A5AIML00T20 CSM profile " +
  "https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf " +
  "subject 18CST204 DBMS AR23";

test("grounded URL and codes pass", () => {
  assert.equal(
    validateGroundedReply(
      "See https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf code A5AIML00T20 subject 18CST204 AR23",
      CTX,
      []
    ),
    true
  );
});

test("hallucinated path on the college domain is rejected", () => {
  assert.equal(validateGroundedReply("See https://adityatekkali.edu.in/fake/page.pdf", CTX, []), false);
});

test("foreign URL is rejected", () => {
  assert.equal(validateGroundedReply("Go https://example.com/x.pdf", CTX, []), false);
});

test("invented employee/subject codes are rejected (incl. digit-led codes)", () => {
  assert.equal(validateGroundedReply("ID A9ZZZ00T99", CTX, []), false);
  assert.equal(validateGroundedReply("Subject code 99ZZZ9999", CTX, []), false);
});

test("retrieved-source URLs pass via the allowed set", () => {
  assert.equal(
    validateGroundedReply("See https://sashi299.github.io/qp/x.pdf", CTX, ["https://sashi299.github.io/qp/x.pdf"]),
    true
  );
});

test("plain prose without URLs/codes passes; bare years are not codes", () => {
  assert.equal(validateGroundedReply("He is a professor in CSM.", CTX, []), true);
  assert.equal(validateGroundedReply("In 2026 the college grew.", CTX, []), true);
});

test("Telugu-script names transliterate for matching", () => {
  assert.equal(T.transliterateTelugu("కిరణ్ కుమార్"), "kiran kumar");
  assert.equal(T.normalizeQuery("కిరణ్ కుమార్").normalized, "kiran kumar");
  // Latin words typed by the user must not be vowel-collapsed.
  assert.ok(T.normalizeQuery("book fee book").normalized.startsWith("book fee book"));
});

test("Telugu phrase substitutions are whole-token (names uncorrupted)", () => {
  const fee = T.normalizeQuery("ఫీజు ఎంత").normalized;
  assert.ok(fee.startsWith("fee how much"), fee);
  assert.equal(T.normalizeQuery("hod evaru").normalized.includes("hod"), true);
});
