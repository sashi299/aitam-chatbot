const test = require("node:test");
const assert = require("node:assert/strict");
const KB = require("../../netlify/functions/lib/knowledge");
const T = require("../../netlify/functions/lib/text");
const { parseFacultyProfile } = require("../../scripts/build_knowledge.js");

// Fixture shaped like data/kb/entities.json faculty records, including a
// listing-name alias and a profile-enriched record. This tests the generic
// resolver behaviour (joined tokens, initials, employee IDs, ambiguity),
// not any single person's hardcoded flow.
const BODDEPALLI = {
  name: "Dr. Boddepalli Kiran Kumar",
  listingName: "Dr.B.Kiran Kumar",
  designation: "Professor",
  department: "csm",
  departmentName: "CSE (Artificial Intelligence & Machine Learning) (CSM)",
  qualification: "Ph.D",
  joiningDate: "07-05-2025",
  employeeId: "A5AIML00T20",
  profileUrl: "https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf",
  sourceUrl: "https://adityatekkali.edu.in/csmfaculty.php",
  sourceId: "web:csmfaculty",
  profile: {
    name: "Dr. Boddepalli Kiran Kumar",
    designation: "Professor",
    department: "CSM",
    email: "drbkk.aitam@gmail.com",
    experience: "17 Years",
    areasOfInterest: "Formal Languages and Automata Theory, Compiler Design",
    responsibilities: "NBA Department Coordinator",
    publications: "Total journal publications - 11",
  },
};
const VANAPALLI = {
  name: "Sri.Vanapalli Kiran Kumar",
  designation: "Assistant Professor",
  department: "cse",
  departmentName: "Computer Science & Engineering (CSE)",
  qualification: "M.Tech",
  joiningDate: "01-05-2024",
  employeeId: "A5CSE00T105",
  profileUrl: "https://adityatekkali.edu.in/faculty/profiles/cse/A5CSE00T105.pdf",
  sourceUrl: "https://adityatekkali.edu.in/csefaculty.php",
  sourceId: "web:csefaculty",
};
const PATRO = {
  name: "Dr. Kiran Kumar Patro",
  designation: "Associate Professor",
  department: "ece",
  departmentName: "Electronics & Communication Engineering (ECE)",
  qualification: "Ph.D.",
  joiningDate: "04-06-2018",
  employeeId: "A5ECE00T72",
  profileUrl: "https://adityatekkali.edu.in/faculty/profiles/ece/A5ECE00T72.pdf",
  sourceUrl: "https://adityatekkali.edu.in/ecefaculty.php",
  sourceId: "web:ecefaculty",
};
const PLACEHOLDER = {
  name: "Sri.Ramesh Hanumanthu",
  designation: "Assistant Professor",
  department: "bsh",
  departmentName: "Basic Sciences & Humanities (BSH)",
  qualification: "M.Sc",
  joiningDate: "",
  employeeId: "A5BSH000T1XX",
  profileUrl: "",
  sourceUrl: "https://adityatekkali.edu.in/bshfaculty.php",
  sourceId: "web:bshfaculty",
};

function fixtureCore() {
  return {
    entities: {
      faculty: [BODDEPALLI, VANAPALLI, PATRO, PLACEHOLDER],
      programs: [],
      departments: [],
      leadership: [],
      contacts: [],
      fees: {},
      hostel: {},
      transport: {},
      placements: {},
      accreditation: {},
    },
    byId: new Map(),
  };
}

function resolve(q) {
  return KB.resolveEntities(fixtureCore(), T.normalizeQuery(q), q, new Map());
}

test("joined-name query resolves to the unique profile (dr.b.kirankumar)", () => {
  const r = resolve("dr.b.kirankumar");
  assert.ok(r, "expected an entity answer");
  assert.equal(r.type, "faculty-person");
  assert.equal(r.facts.employeeId, "A5AIML00T20");
  assert.match(r.reply, /Boddepalli Kiran Kumar/);
  assert.match(r.reply, /Professor/);
  assert.match(r.reply, /17 Years/);
  assert.equal(r.sources[0].url, "https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf");
});

test("initial and full-name variants resolve to the same person", () => {
  for (const q of ["Dr B Kiran Kumar", "dr.b.kiran.kumar", "Boddepalli Kiran Kumar", "B Kiran Kumar"]) {
    const r = resolve(q);
    assert.ok(r && r.type === "faculty-person", `${q} should resolve uniquely`);
    assert.equal(r.facts.employeeId, "A5AIML00T20", q);
  }
});

test("employee ID resolves directly; placeholder IDs never match", () => {
  const r = resolve("A5AIML00T20");
  assert.ok(r && r.type === "faculty-person");
  assert.equal(r.facts.employeeId, "A5AIML00T20");
  const bogus = resolve("A5BSH000T1XX");
  assert.ok(!bogus || bogus.type !== "faculty-person", "placeholder employee ID must not resolve to a person");
});

test("branch-restricted short name picks the matching department's person", () => {
  const r = resolve("CSM Kiran Kumar professor");
  assert.ok(r && r.type === "faculty-person");
  assert.equal(r.facts.employeeId, "A5AIML00T20");
});

test("ambiguous short names ask the student to choose, with department buttons", () => {
  for (const q of ["Kiran Kumar", "Kiran sir details"]) {
    const r = resolve(q);
    assert.ok(r, `expected clarification for ${q}`);
    assert.equal(r.type, "faculty-ambiguous", q);
    assert.ok(r.clarify && r.clarify.buttons.length >= 2, q);
    const values = r.clarify.buttons.map((b) => b.value);
    assert.ok(values.includes("A5AIML00T20"), `${q}: buttons should carry employee IDs`);
    assert.ok(r.clarify.buttons.some((b) => /CSM/.test(b.label)), q);
  }
});

test("unrelated queries are not hijacked by the faculty matcher", () => {
  assert.equal(resolve("What is the hostel fee?"), null);
  const principal = resolve("who is the principal");
  assert.ok(!principal || principal.type !== "faculty-person");
});

test("profile parser extracts structured fields generically", () => {
  const text = [
    "Name: Dr. Boddepalli Kiran Kumar",
    "Employee ID: A5AIML00T20",
    "Designation: Professor",
    "Department: CSM",
    "Email id: drbkk.aitam@gmail.com",
    "Date of Joining in the Institution: 07-05-2025",
    "Academic Excellence:",
    "QUALIFICATION BOARD / UNIVERSITY DIVISION YEAR Ph. D(CSE) ANU - 2021 M. Tech (CSE) Andhra University 2008",
    "Total Years of Experience (Teaching/Industry): 17 Years",
    "Period Organization/Institution/Industry Designation May-2025 Till date AITAM Professor",
    "Areas of Interest:",
    "1. Formal Languages and Automata Theory 2. Compiler Design",
    "Other Responsibilities:",
    "1. NBA Department Coordinator 2. NAAC C-1 Coordinator",
    "Details of Publications:",
    "Total journal publications - 11 (SCOPUS-08)",
  ].join("\n");
  const p = parseFacultyProfile(text);
  assert.equal(p.name, "Dr. Boddepalli Kiran Kumar");
  assert.equal(p.employeeId, "A5AIML00T20");
  assert.equal(p.designation, "Professor");
  assert.equal(p.department, "CSM");
  assert.equal(p.joiningDate, "07-05-2025");
  assert.match(p.qualification, /Ph\. D\(CSE\)/);
  assert.equal(p.experience, "17 Years");
  assert.match(p.areasOfInterest, /Compiler Design/);
  assert.match(p.responsibilities, /NBA Department Coordinator/);
  assert.match(p.publications, /Total journal publications - 11/);
  assert.equal(p.email, "drbkk.aitam@gmail.com");
});

test("joined-token splitting uses the index vocabulary", () => {
  const vocab = new Set(["kiran", "kumar", "hostel", "fees", "database"]);
  assert.deepEqual(KB.splitJoinedVocab(vocab, "kirankumar"), ["kiran", "kumar"]);
  assert.deepEqual(KB.splitJoinedVocab(vocab, "hostelfees"), ["hostel", "fees"]);
  assert.deepEqual(KB.splitJoinedVocab(vocab, "kiran"), []);
  assert.deepEqual(KB.splitJoinedVocab(vocab, "zzzzzz"), []);
});
