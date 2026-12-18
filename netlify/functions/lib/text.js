// Shared text normalization, query understanding and vocabulary for AITAM chatbot.
// CommonJS so the build scripts and the Netlify function use exactly the same logic.

const TELUGU_SUBS = [
  // longest/most specific first
  ["ప్రధానోపాధ్యాయుడు", " principal "],
  ["ప్రధానోపాధ్యాయులు", " principal "],
  ["విభాగాధిపతి", " hod head of department "],
  ["అధ్యాపకులు", " faculty "],
  ["అధ్యాపకుడు", " faculty "],
  ["అధ్యాపక", " faculty "],
  ["ఉపాధ్యాయులు", " faculty "],
  ["సిబ్బంది", " staff "],
  ["విభాగాలు", " departments "],
  ["విభాగం", " department "],
  ["విభాగంలో", " department in "],
  ["డిపార్ట్మెంట్", " department "],
  ["డిపార్ట్మెంట్లు", " departments "],
  ["ప్రిన్సిపాల్", " principal "],
  ["డైరెక్టర్", " director "],
  ["చైర్మన్", " chairman "],
  ["ఛైర్మన్", " chairman "],
  ["కార్యదర్శి", " secretary "],
  ["హాస్టల్", " hostel "],
  ["హాస్టళ్లు", " hostels "],
  ["వసతి గృహం", " hostel "],
  ["వసతిగృహం", " hostel "],
  ["వసతి", " hostel facility "],
  ["బస్సు", " bus "],
  ["బస్సులు", " buses "],
  ["బస్", " bus "],
  ["రవాణా", " transport "],
  ["ట్రాన్స్పోర్ట్", " transport "],
  ["ఫీజు", " fee "],
  ["ఫీజులు", " fees "],
  ["ఫీసు", " fee "],
  ["ఫీస్", " fee "],
  ["రుసుము", " fee "],
  ["ప్రవేశం", " admission "],
  ["ప్రవేశాలు", " admissions "],
  ["అడ్మిషన్", " admission "],
  ["అడ్మిషన్లు", " admissions "],
  ["ప్లేస్మెంట్", " placement "],
  ["ప్లేస్మెంట్లు", " placements "],
  ["ఉద్యోగ", " job "],
  ["ఉద్యోగాలు", " jobs "],
  ["పరీక్షలు", " exams "],
  ["పరీక్ష", " exam "],
  ["ఫలితాలు", " results "],
  ["రిజల్ట్", " result "],
  ["సిలబస్", " syllabus "],
  ["పాఠ్యప్రణాళిక", " syllabus "],
  ["పాఠ్యాంశాలు", " syllabus subjects "],
  ["కోర్సులు", " courses "],
  ["కోర్సు", " course "],
  ["బ్రాంచ్లు", " branches "],
  ["బ్రాంచ్", " branch "],
  ["శాఖలు", " branches "],
  ["శాఖ", " branch "],
  ["కళాశాల", " college "],
  ["విద్యార్థులు", " students "],
  ["విద్యార్థి", " student "],
  ["తల్లిదండ్రులు", " parents "],
  ["సంప్రదించండి", " contact "],
  ["సంప్రదింపు", " contact "],
  ["ఫోన్", " phone "],
  ["ఫోన్ నంబర్", " phone number "],
  ["ఈమెయిల్", " email "],
  ["చిరునామా", " address "],
  ["లైబ్రరీ", " library "],
  ["గ్రంథాలయం", " library "],
  ["సౌకర్యాలు", " facilities "],
  ["సౌకర్యం", " facility "],
  ["అర్హత", " qualification "],
  ["జీతం", " salary "],
  ["ర్యాంక్", " rank "],
  ["సీట్లు", " seats "],
  ["సీటు", " seat "],
  ["ఎంట్రన్స్", " entrance "],
  ["పరిశోధన", " research "],
  ["అక్రెడిటేషన్", " accreditation "],
  ["ఎన్ఐఆర్ఎఫ్", " nirf "],
  ["సంవత్సరం", " year "],
  ["సెమిస్టర్", " semester "],
  ["విశ్వవిద్యాలయం", " university "],
  ["ప్రభుత్వ", " government "],
  ["ప్రైవేట్", " private "],
  ["ఎవరు", " who "],
  ["ఎవరి", " whose "],
  ["ఎంత", " how much "],
  ["ఎక్కడ", " where "],
  ["ఎప్పుడు", " when "],
  ["ఎలా", " how "],
  ["ఏమిటి", " what "],
  ["ఏది", " which "],
  ["చెప్పండి", " tell "],
  ["చెప్పు", " tell "],
  ["గురించి", " about "],
  ["కావాలి", " want "],
  ["ఉందా", " is there "],
  ["ఉన్నాయా", " are there "],
  ["ఉన్నాయి", " are available "],
  ["ఉంది", " is available "],
  ["కోసం", " for "],
  ["నుండి", " from "],
  ["లో", " in "],
  ["కి", " to "],
  ["మరియు", " and "],
  ["తో", " with "],
  ["అనే", " called "],
  ["ఏ", " which "],
  ["మొత్తం", " total "],
  ["జాబితా", " list "],
  ["పేరు", " name "],
  ["పేర్లు", " names "],
  ["హెచ్ఓడి", " hod "],
  ["ఈసీఈ", " ece "],
  ["ఈసిఈ", " ece "],
  // Branch codes typed in Telugu script (common long/short-vowel spellings).
  // These must map BEFORE generic transliteration, which would otherwise
  // produce unusable forms like "sisdi"/"sisi" that no alias recognizes.
  ["కంప్యూటర్ సైన్స్", " cse "],
  ["డేటా సైన్స్", " csd "],
  ["సైబర్ సెక్యూరిటీ", " csc "],
  ["ఆర్టిఫిషియల్ ఇంటెలిజెన్స్", " csm "],
  ["సీఎస్డీ", " csd "],
  ["సిఎస్‌డి", " csd "],
  ["సిఎస్‌డీ", " csd "],
  ["సీఎస్డి", " csd "],
  ["సీఎస్ఈ", " cse "],
  ["సిఎస్‌ఇ", " cse "],
  ["సీఎస్ఇ", " cse "],
  ["సిఎస్‌ఈ", " cse "],
  ["సీఎస్ఎం", " csm "],
  ["సిఎస్‌ఎం", " csm "],
  ["సీఎస్‌సీ", " csc "],
  ["సీఎస్సీ", " csc "],
  ["సిఎస్‌సి", " csc "],
  ["ఈఈఈ", " eee "],
  ["ఇఈఈ", " eee "],
  ["మెకానికల్", " mech "],
  ["సివిల్", " civil "],
  ["ఐటీ", " it "],
  // Question-paper vocabulary + common subject acronyms in Telugu script.
  ["ప్రశ్నాపత్రాలు", " question papers "],
  ["ప్రశ్నాపత్రం", " question paper "],
  ["పేపర్లు", " papers "],
  ["పేపర్", " paper "],
  ["డీబీఎంఎస్", " dbms "],
  ["డిబిఎంఎస్", " dbms "],
  ["ఎంఎఫ్సీఎస్", " mfcs "],
  ["ఎంఫ్సిఎస్", " mfcs "],
  ["పైథాన్", " python "],
  ["డేటా స్ట్రక్చర్స్", " data structures "],
  ["ఆపరేటింగ్ సిస్టమ్స్", " operating systems "],
  ["ఇమెయిల్", " email "],
  ["క్యాంటీన్", " canteen "],
];

const TANGLISH_MAP = {
  entha: "how much",
  entho: "how much",
  ela: "how",
  elaa: "how",
  evaru: "who",
  evaru: "who",
  ekkada: "where",
  eppudu: "when",
  epudu: "when",
  emiti: "what",
  enti: "what",
  emi: "what",
  cheppandi: "tell",
  cheppu: "tell",
  gurinchi: "about",
  kosam: "for",
  nundi: "from",
  tho: "with",
  lo: "in",
  ki: "to",
  ku: "to",
  unnayi: "are available",
  unnaya: "are there",
  unda: "is there",
  undha: "is there",
  undi: "is available",
  untundi: "is",
  avutundi: "is",
  kotha: "new",
  kottha: "new",
  taza: "latest",
  ippudu: "now",
  eroju: "today",
  ee: "this",
  roju: "day",
  pariksha: "exam",
  parikshalu: "exams",
  phalitalu: "results",
  phalitam: "result",
  vidyarthi: "student",
  vidyarthulu: "students",
  adhyapakulu: "faculty",
  adhyapakudu: "faculty",
  prinsipalu: "principal",
  principalu: "principal",
  directoru: "director",
  chairmanu: "chairman",
  hodgaru: "hod",
  kampas: "campus",
  vasathulu: "facilities",
  vasathi: "hostel",
  hostelu: "hostel",
  busu: "bus",
  bassu: "bus",
  fee: "fee",
  fees: "fees",
  feelu: "fees",
  dabbulu: "fees money",
  cuttalu: "fees",
  chaduvu: "education",
  collegeu: "college",
  kalam: "college",
  courses: "courses",
  course: "course",
  branch: "branch",
  branches: "branches",
  btech: "btech",
  mtech: "mtech",
  eamcet: "eapcet eamcet",
  eapcet: "eapcet",
  ranku: "rank",
  seatlu: "seats",
  seat: "seat",
  timings: "timings",
  timingu: "timings",
  routine: "routine timetable",
  timetable: "timetable",
  resultlu: "results",
  results: "results",
  joblu: "jobs",
  placment: "placement",
  placements: "placements",
  package: "package salary",
  company: "company",
  companies: "companies",
  hostel: "hostel",
  transport: "transport",
  contact: "contact",
  phone: "phone",
  address: "address",
  library: "library",
  facilities: "facilities",
  facility: "facility",
  syllabus: "syllabus",
  regulation: "regulation",
  sem: "semester",
  year: "year",
};

const ABBREVIATIONS = {
  hod: "hod head of department",
  hods: "hod head of department",
  cse: "cse computer science engineering computers",
  ece: "ece electronics communication engineering",
  eee: "eee electrical electronics engineering",
  mech: "mech mechanical engineering",
  me: "me mechanical engineering",
  civil: "civil civil engineering",
  it: "it information technology",
  csm: "csm cse aiml artificial intelligence machine learning ai ml",
  aiml: "aiml csm artificial intelligence machine learning cse",
  csd: "csd cse data science",
  sisdi: "csd cse data science",
  siesdi: "csd cse data science",
  sisi: "cse computer science engineering",
  siesi: "cse computer science engineering",
  csc: "csc cse cyber security",
  bsh: "bsh basic sciences humanities maths physics chemistry english",
  mba: "mba management studies business administration",
  mca: "mca computer applications",
  bba: "bba business administration",
  bca: "bca computer applications",
  btech: "btech b tech undergraduate ug engineering",
  mtech: "mtech m tech postgraduate pg engineering",
  tpo: "tpo training placement officer placement cell",
  ar25: "ar25 ar 25 autonomous regulations 2025",
  ar23: "ar23 ar 23 autonomous regulations 2023",
  ar24: "ar24 ar 24 autonomous regulations 2024",
  ar22: "ar22 ar 22 autonomous regulations 2022",
  ar20: "ar20 ar 20 autonomous regulations 2020",
  eapcet: "eapcet eamcet entrance exam",
  eamcet: "eapcet eamcet entrance exam",
  catb: "cat b catb management quota category b",
  "cat-b": "cat b catb management quota category b",
  nri: "nri foreign quota",
  convener: "convener a category counselling",
  polycet: "polycet polytechnic entrance",
  lateral: "lateral entry leet",
  deans: "dean",
  dean: "dean",
  vc: "vice chairman",
  coo: "chief operating officer",
  iqac: "iqac internal quality assurance cell",
  nirf: "nirf national institutional ranking framework",
  naac: "naac accreditation",
  nba: "nba accreditation",
  aicte: "aicte approval",
  ugc: "ugc",
  jntugv: "jntu gv jntuk kakinada university",
  jntuk: "jntu kakinada university",
  rnd: "rnd research development",
  tpc: "tpc training placement cell",
  cgc: "cgc career guidance counselling",
  nss: "nss national service scheme",
  ncc: "ncc national cadet corps",
  edc: "edc entrepreneurship development cell",
  iipc: "iipc industry institute partnership cell",
  iic: "iic innovation incubation",
  fdp: "fdp faculty development program",
  ebsb: "ebsb ek bharat shreshtha bharat",
  mou: "mou memorandum understanding",
  aqar: "aqar annual quality assurance report",
  rti: "rti right to information",
};

const BRANCH_ALIASES = {
  // "sisi"/"sisdi" are the generic-transliteration outputs for the Telugu
  // spellings సీఎస్ఈ/సీఎస్డీ when a spelling variant slips past TELUGU_SUBS.
  cse: ["cse", "computer science", "computers", "computer science and engineering", "cs", "sisi", "siesi"],
  ece: ["ece", "electronics", "electronics and communication", "e c e"],
  eee: ["eee", "electrical", "electrical and electronics", "e e e"],
  mech: ["mech", "mechanical", "mechanical engineering", "me", "mekanikal"],
  civil: ["civil", "civil engineering", "ce"],
  it: ["it", "information technology"],
  csm: ["csm", "aiml", "ai ml", "artificial intelligence", "machine learning", "cse aiml", "sisem", "siesam"],
  csd: ["csd", "data science", "cse data science", "ds", "sisdi", "siesdi"],
  csc: ["csc", "cyber security", "cse cyber security", "cybersecurity", "sisc", "siesasi"],
  bsh: ["bsh", "bs & h", "bs&h", "bs h", "basic science", "basic sciences", "basic sciences & humanities", "humanities", "maths", "mathematics", "physics", "chemistry", "english"],
  mba: ["mba", "management studies", "business administration"],
  mca: ["mca", "computer applications", "master of computer applications"],
  bba: ["bba", "bachelor of business administration"],
  bca: ["bca", "bachelor of computer applications"],
  diploma: ["diploma", "polytechnic", "poly"],
};

const STAFF_ROLE_ALIASES = {
  principal: ["principal", "ప్రిన్సిపాల్", "prinsipalu", "ప్రధానోపాధ్యాయుడు"],
  director: ["director", "డైరెక్టర్", "directoru", "directoru"],
  chairman: ["chairman", "చైర్మన్", "chairmanu", "ఛైర్మన్"],
  secretary: ["secretary", "కార్యదర్శి"],
  "vice chairman": ["vice chairman", "vice-chairman", "vc"],
  "dean academics": ["dean academics", "academic dean", "dean academic"],
  "dean r&d": ["dean r&d", "dean research", "research dean", "dean r and d"],
  "dean iqac": ["dean iqac", "iqac dean"],
  "dean student affairs": ["dean student affairs", "student affairs dean"],
  tpo: ["tpo", "training placement officer", "placement officer", "head placement", "dean t&p", "dean training placement"],
  registrar: ["registrar"],
  "exam controller": ["exam controller", "controller of examinations", "coe"],
};

const SECTIONS = {
  admissions: ["admission", "admissions", "apply", "application", "eapcet", "eamcet", "cat b", "nri", "counselling", "seat", "intake", "eligibility", "fee reimbursement", "scholarship"],
  fees: ["fee", "fees", "tuition", "cost", "payment", "scholarship", "reimbursement"],
  programs: ["program", "programs", "programme", "programmes", "course", "courses", "branch", "branches", "btech", "mtech", "mba", "mca", "bba", "bca", "diploma", "degree", "specialization"],
  departments: ["department", "departments", "dept", "branch department", "hod", "hods", "head of department", "heads of department", "department head"],
  faculty: ["faculty", "professor", "assistant professor", "associate professor", "teacher", "staff", "qualification", "experience"],
  leadership: ["principal", "director", "chairman", "secretary", "dean", "leadership", "correspondent", "management"],
  placements: ["placement", "placements", "job", "jobs", "recruiter", "recruiters", "company", "companies", "package", "salary", "lpa", "internship", "training"],
  hostel: ["hostel", "hostels", "boarding", "mess", "warden", "room", "ac room", "boys hostel", "girls hostel"],
  transport: ["transport", "bus", "buses", "route", "routes", "driver", "pickup", "college bus"],
  library: ["library", "books", "journals", "digital library", "opac", "e resources"],
  facilities: ["facility", "facilities", "campus", "lab", "labs", "clinic", "hospital", "sports", "canteen", "cafeteria", "gym", "wifi", "internet", "infrastructure"],
  contact: ["contact", "phone", "email", "address", "location", "reach", "map", "helpline", "mobile"],
  examinations: ["exam", "exams", "examination", "timetable", "time table", "mid", "semester", "results", "result", "hall ticket", "malpractice", "revaluation", "supplementary"],
  circulars: ["circular", "circulars", "notice", "notices", "notification", "announcement", "latest", "news", "event", "holiday", "update"],
  accreditation: ["accreditation", "naac", "nba", "aicte", "nirf", "ranking", "approval", "autonomous", "ugc"],
  research: ["research", "publication", "patent", "phd", "r&d", "r & d", "r and d", "rnd", "research and development", "research & development", "research development", "research cell", "r&d cell", "research and development cell", "research & development cell", "research centre", "research center", "research activities", "research policy", "research publications", "research reports", "funding", "consultancy", "innovation"],
  campus: ["campus", "life", "sports", "games", "nss", "ncc", "clubs", "events", "cultural", "hostel", "transport", "safety", "anti ragging", "grievance"],
  governance: ["governing body", "board", "committee", "committees", "iqac", "minutes", "policy", "policies"],
  about: ["about", "history", "vision", "mission", "motto", "founder", "established", "overview"],
  downloads: ["download", "downloads", "brochure", "prospectus", "form", "forms", "document", "documents"],
  syllabus: ["syllabus", "curriculum", "course structure", "regulation", "regulations", "subject", "subjects", "semester", "unit", "credits"],
  results: ["result", "results", "marks", "grade", "gpa"],
  "question-papers": ["question paper", "question papers", "qp", "previous paper", "old paper", "mid paper"],
  general: [],
};

// Concept lexicon shared by query expansion, card generation and test generation.
const CONCEPTS = [
  { id: "btech", section: "programs", aliases: ["btech", "b tech", "b.tech", "ug", "undergraduate", "engineering branches", "బీటెక్", "btech lo", "b.tech course"] },
  { id: "mtech", section: "programs", aliases: ["mtech", "m tech", "m.tech", "pg", "postgraduate", "ఎంటెక్", "mtech lo"] },
  { id: "mba", section: "programs", aliases: ["mba", "management studies", "business administration", "ఎంబీఏ"] },
  { id: "mca", section: "programs", aliases: ["mca", "computer applications", "master of computer applications", "ఎంసీఏ"] },
  { id: "bba", section: "programs", aliases: ["bba", "bachelor of business administration"] },
  { id: "bca", section: "programs", aliases: ["bca", "bachelor of computer applications"] },
  { id: "diploma", section: "programs", aliases: ["diploma", "polytechnic", "poly", "డిప్లొమా"] },
  { id: "branches", section: "programs", aliases: ["branch", "branches", "courses", "specializations", "streams", "intake", "seats", "బ్రాంచ్లు", "శాఖలు", "branchlu", "seatlu"] },
  { id: "fees", section: "fees", aliases: ["fee", "fees", "fee structure", "tuition", "college fee", "course fee", "ఫీజు", "ఫీసు", "fee entha", "fees entha", "feelu", "dabbulu"] },
  { id: "hostel", section: "hostel", aliases: ["hostel", "hostels", "boarding", "mess", "warden", "boys hostel", "girls hostel", "హాస్టల్", "hostel fee", "vasathi"] },
  { id: "transport", section: "transport", aliases: ["transport", "bus", "buses", "route", "routes", "college bus", "బస్సు", "రవాణా", "bus fee", "bus route"] },
  { id: "placements", section: "placements", aliases: ["placement", "placements", "job", "jobs", "recruiter", "recruiters", "companies", "package", "lpa", "placed", "ప్లేస్మెంట్", "ఉద్యోగాలు", "placement entha"] },
  { id: "admissions", section: "admissions", aliases: ["admission", "admissions", "apply", "application", "eapcet", "eamcet", "entrance", "counselling", "cat b", "nri", "eligibility", "ప్రవేశం", "అడ్మిషన్", "admission ela"] },
  { id: "contact", section: "contact", aliases: ["contact", "phone", "phone number", "email", "address", "location", "helpline", "mobile", "సంప్రదింపు", "ఫోన్", "చిరునామా", "contact number"] },
  { id: "principal", section: "leadership", aliases: ["principal", "ప్రిన్సిపాల్", "prinsipalu", "ప్రధానోపాధ్యాయుడు"] },
  { id: "director", section: "leadership", aliases: ["director", "డైరెక్టర్", "directoru"] },
  { id: "chairman", section: "leadership", aliases: ["chairman", "చైర్మన్", "chairmanu"] },
  { id: "leadership", section: "leadership", aliases: ["leadership", "dean", "deans", "management", "governing body", "board of directors", "secretary"] },
  { id: "faculty", section: "faculty", aliases: ["faculty", "professor", "professors", "teachers", "staff", "అధ్యాపకులు", "faculty names", "faculty list"] },
  { id: "departments", section: "departments", aliases: ["department", "departments", "dept", "hod", "hods", "head of department", "heads of department", "విభాగం", "విభాగాలు", "departments list"] },
  { id: "library", section: "library", aliases: ["library", "books", "journals", "లైబ్రరీ", "గ్రంథాలయం"] },
  { id: "facilities", section: "facilities", aliases: ["facilities", "facility", "campus facilities", "infrastructure", "labs", "clinic", "sports", "canteen", "wifi", "సౌకర్యాలు"] },
  { id: "syllabus", section: "syllabus", aliases: ["syllabus", "curriculum", "course structure", "regulation", "subjects", "సిలబస్", "పాఠ్యప్రణాళిక", "ar25", "ar23"] },
  { id: "exams", section: "examinations", aliases: ["exam", "exams", "examination", "timetable", "time table", "mid exam", "semester exam", "పరీక్ష", "పరీక్షలు", "pariksha"] },
  { id: "results", section: "results", aliases: ["result", "results", "marks", "grade", "ఫలితాలు", "రిజల్ట్", "phalitalu"] },
  { id: "circulars", section: "circulars", aliases: ["circular", "circulars", "notice", "notices", "latest", "news", "announcement", "సర్క్యులర్", "నోటీసు", "kotha notice"] },
  { id: "accreditation", section: "accreditation", aliases: ["naac", "nba", "aicte", "nirf", "ranking", "accreditation", "autonomous", "approval"] },
  { id: "research", section: "research", aliases: ["research", "publication", "patent", "phd", "r&d", "r & d", "r and d", "rnd", "research and development", "research & development", "research development", "research cell", "r&d cell", "research and development cell", "research & development cell", "research centre", "research center", "research activities", "research policy", "research publications", "research reports", "funding", "consultancy", "innovation", "పరిశోధన"] },
  { id: "campus", section: "campus", aliases: ["campus", "hostel", "transport", "sports", "nss", "ncc", "clubs", "safety", "anti ragging", "grievance"] },
  { id: "iqac", section: "governance", aliases: ["iqac", "quality assurance", "aqar", "naac"] },
  { id: "governance", section: "governance", aliases: ["governing body", "committees", "minutes", "policy", "board of directors"] },
  { id: "about", section: "about", aliases: ["about", "history", "vision", "mission", "established", "overview"] },
  { id: "downloads", section: "downloads", aliases: ["download", "downloads", "brochure", "prospectus", "forms"] },
  { id: "questionpapers", section: "question-papers", aliases: ["question paper", "question papers", "previous paper", "qp", "old paper", "mid paper"] },
  { id: "contact", section: "contact", aliases: ["contact", "phone", "email", "address", "location"] },
];

const BRANCH_KEYS = Object.keys(BRANCH_ALIASES);
const REGULATIONS = ["ar25", "ar24", "ar23", "ar22", "ar20", "ar19", "ar18", "ar16", "ar13"];

function normalizeUnicode(s) {
  return String(s || "").normalize("NFC");
}

function applyTelugu(text) {
  // Whole-token replacement only: naive substring substitution corrupts
  // names containing a mapped syllable (e.g. "కి" inside "కిరణ్" would
  // become " to ran"). Pad with spaces and swap space-delimited tokens.
  let out = ` ${String(text || "")} `;
  for (const [te, en] of TELUGU_SUBS) {
    const needle = ` ${te} `;
    if (out.includes(needle)) out = out.split(needle).join(` ${en} `);
  }
  return out.replace(/\s+/g, " ").trim();
}

// Generic Telugu-script transliteration (names/words not in TELUGU_SUBS):
// e.g. "కిరణ్ కుమార్" -> "kiran kumar", so person resolution sees Latin
// tokens. Consonants carry an inherent "a"; matras replace it and the
// virama suppresses it. Approximation is fine for matching: vowels are
// normalised later by token cleanup.
const TE_CONSONANTS = {
  "\u0C15": "k", "\u0C16": "kh", "\u0C17": "g", "\u0C18": "gh", "\u0C19": "ng",
  "\u0C1A": "ch", "\u0C1B": "chh", "\u0C1C": "j", "\u0C1D": "jh", "\u0C1E": "ny",
  "\u0C1F": "t", "\u0C20": "th", "\u0C21": "d", "\u0C22": "dh", "\u0C23": "n",
  "\u0C24": "t", "\u0C25": "th", "\u0C26": "d", "\u0C27": "dh", "\u0C28": "n",
  "\u0C2A": "p", "\u0C2B": "ph", "\u0C2C": "b", "\u0C2D": "bh", "\u0C2E": "m",
  "\u0C2F": "y", "\u0C30": "r", "\u0C32": "l", "\u0C33": "l", "\u0C34": "l",
  "\u0C35": "v", "\u0C36": "s", "\u0C37": "sh", "\u0C38": "s", "\u0C39": "h",
};
const TE_VOWELS = {
  "\u0C05": "a", "\u0C06": "aa", "\u0C07": "i", "\u0C08": "ee", "\u0C09": "u",
  "\u0C0A": "oo", "\u0C0B": "ru", "\u0C0E": "e", "\u0C0F": "ee", "\u0C10": "ai",
  "\u0C12": "o", "\u0C13": "oo", "\u0C14": "au",
};
const TE_MATRAS = {
  "\u0C3E": "aa", "\u0C3F": "i", "\u0C40": "ee", "\u0C41": "u", "\u0C42": "oo",
  "\u0C43": "ru", "\u0C46": "e", "\u0C47": "ee", "\u0C48": "ai", "\u0C4A": "o",
  "\u0C4B": "oo", "\u0C4C": "au",
};
const TE_VIRAMA = "\u0C4D";

function transliterateTelugu(text) {
  const chars = [...String(text || "")];
  let out = "";
  let run = "";
  const flush = () => {
    // Collapse long vowels only inside Telugu-derived runs (కుమార్ ->
    // "kumaar" -> "kumar"); Latin words typed by the user stay untouched.
    out += run.replace(/aa+/g, "a").replace(/ee+/g, "i").replace(/oo+/g, "u");
    run = "";
  };
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (TE_VOWELS[ch]) { run += TE_VOWELS[ch]; continue; }
    if (TE_MATRAS[ch]) { run += TE_MATRAS[ch]; continue; }
    if (ch === TE_VIRAMA) continue;
    if (ch === "\u0C02") { run += "m"; continue; }
    if (ch === "\u0C03") { run += "h"; continue; }
    if (TE_CONSONANTS[ch]) {
      run += TE_CONSONANTS[ch];
      const next = chars[i + 1] || "";
      // Inherent vowel unless a matra/virama follows.
      if (!TE_MATRAS[next] && next !== TE_VIRAMA) run += "a";
      continue;
    }
    flush();
    out += ch;
  }
  flush();
  return out;
}

function applyTanglish(text) {
  return text.replace(/\b[a-z]+\b/g, (w) => TANGLISH_MAP[w] || w);
}

function expandAbbreviations(text) {
  // STATIC_TYPOS is declared further below but initialized before any
  // normalizeQuery() call at runtime (module-load order), so referencing it
  // here is safe and makes common misspellings (facuty, fess, timmings...)
  // participate in concept/branch detection, not only in vocab correction.
  return text.replace(/\b[a-z][a-z0-9-]*\b/g, (w) => ABBREVIATIONS[w] || STATIC_TYPOS[w] || w);
}

function detectLanguage(raw) {
  if (/[\u0C00-\u0C7F]/.test(raw)) return "te";
  if (/\b(lo|ki|tho|nundi|ela|entha|undi|unnayi|unda|kotha|kottha|taza|eroju|ippudu|emaina|emostayi|avvocha|gurinchi|cheppandi|untundi|unnaya|evaru|ekkadiki|ekkada|epudu|eppudu|pariksha|phalitalu|vasathi|adhyapakulu|prinsipalu|seatlu|feelu|dabbulu)\b/i.test(raw)) return "tanglish";
  return "en";
}

function normalizeQuery(raw) {
  const original = normalizeUnicode(raw).trim();
  let text = original.toLowerCase();
  text = text.replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"');
  text = applyTelugu(text);
  text = transliterateTelugu(text);
  text = text.replace(/[\u0C00-\u0C7F]+/g, " ");
  text = applyTanglish(text);
  text = text.replace(/[^a-z0-9+&./'-]+/g, " ");
  // Dotted degree spellings ("M.Tech", "B.Tech") must hit the same intent and
  // concept aliases as "mtech"/"btech"; otherwise "M.Tech details" lost the
  // programmes intent while the mtech concept still matched.
  text = text
    .replace(/\bb\.\s*tech\b/g, "btech")
    .replace(/\bm\.\s*tech\b/g, "mtech")
    .replace(/\bb\.\s*sc\b/g, "bsc")
    .replace(/\bm\.\s*sc\b/g, "msc")
    .replace(/\s+/g, " ")
    .trim();
  // Expand common abbreviations both before and after punctuation cleanup.
  const abbrevExpanded = expandAbbreviations(text);
  const tokens = tokenize(text);
  const expandedTokens = [...new Set([...tokens, ...tokenize(abbrevExpanded)])];
  // Detect intents/concepts/branches on BOTH the raw text and the
  // abbreviation/typo-expanded text, so misspellings and abbreviations
  // (facuty->faculty, fess->fee, bs&h->bsh) are recognized everywhere.
  const intents = [];
  for (const [section, aliases] of Object.entries(SECTIONS)) {
    if (aliases.some((a) => phraseIn(text, a) || phraseIn(abbrevExpanded, a))) intents.push(section);
  }
  const concepts = [];
  for (const c of CONCEPTS) {
    if (c.aliases.some((a) => phraseIn(text, a) || phraseIn(abbrevExpanded, a))) concepts.push(c.id);
  }
  const branches = BRANCH_KEYS.filter((b) =>
    BRANCH_ALIASES[b].some((a) => phraseIn(text, a) || phraseIn(abbrevExpanded, a))
  );
  const regulations = REGULATIONS.filter((r) => new RegExp(`\\b${r}\\b`).test(text));
  const years = [];
  const ym = text.match(/\b([1-4])\s*(?:st|nd|rd|th)?\s*(?:year|yr)\b/g) || [];
  ym.forEach((m) => years.push(Number(m.match(/\d/)[0])));
  const sem = text.match(/\b([12])\s*(?:st|nd|rd|th)?\s*(?:sem|semester)\b/);
  const language = detectLanguage(original);
  let conceptText = "";
  for (const id of concepts) {
    const c = CONCEPTS.find((x) => x.id === id);
    if (c) conceptText += ` ${c.id} ${c.aliases.join(" ")}`;
  }
  for (const b of branches) conceptText += ` ${b} ${BRANCH_ALIASES[b].join(" ")}`;
  for (const r of regulations) conceptText += ` ${r} ar ${r.replace("ar", "")} regulation autonomous`;
  const normalized = `${abbrevExpanded} ${conceptText}`.replace(/\s+/g, " ").trim();
  return {
    raw: original,
    text: abbrevExpanded,
    normalized,
    tokens,
    expandedTokens,
    language,
    intents: [...new Set(intents)],
    concepts: [...new Set(concepts)],
    branches: [...new Set(branches)],
    regulations,
    years: [...new Set(years)],
    semester: sem ? Number(sem[1]) : null,
    isQuestionPaper: /question\s*paper|previous\s*paper|\bqp\b/i.test(text),
    asksPerson: /\b(who|whose|evaru|name of|details of|profile)\b/i.test(text),
    asksList: /\b(list|names|all|which|what are|branches|courses|faculty)\b/i.test(text),
    asksCount: /\b(how many|count|number of|intake|seats|strength)\b/i.test(text),
    asksFee: /\b(fee|fees|tuition|cost|how much)\b/i.test(text),
    asksContact: /\b(contact|phone|email|address|number|call)\b/i.test(text),
  };
}

function phraseIn(text, phrase) {
  const p = String(phrase).toLowerCase().trim();
  if (!p) return false;
  if (/^[a-z0-9]+$/.test(p)) return new RegExp(`\\b${escapeRe(p)}\\b`, "i").test(text);
  return text.includes(p);
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const STOPWORDS = new Set(
  ("a an the is are was were be been being am do does did done have has had having " +
    "what which who whom whose when where why how i me my we our you your he she it they them their " +
    "this that these those in on at to for from by with about of and or not no yes please tell give show " +
    "can could would should will shall may might must need want know any some all also very much many more " +
    "there here available get got make made using use used per as into than then so if but because").split(" ")
);

function tokenize(s) {
  const norm = normalizeUnicode(s)
    .toLowerCase()
    .replace(/\bb\.?\s*tech\b/g, " btech ")
    .replace(/\bm\.?\s*tech\b/g, " mtech ")
    .replace(/\bb\.?\s*sc\b/g, " bsc ")
    .replace(/\bm\.?\s*sc\b/g, " msc ")
    .replace(/\bcse\s*[\(\[-]*\s*ds\s*[\)\]]*/g, " csd cse ds data science ")
    .replace(/\bcse\s*[\(\[-]*\s*(?:ai\s*&?\s*ml|aiml)\s*[\)\]]*/g, " csm cse aiml ai ml ")
    .replace(/\bcse\s*[\(\[-]*\s*(?:cs|cyber\s*security)\s*[\)\]]*/g, " csc cse cyber security ")
    .replace(/\bcat[-\s]*b\b/g, " catb cat b ")
    .replace(/\bjntu[-\s]*gv\b/g, " jntugv jntu gv ")
    .replace(/\bar[-\s_]*(\d{2})\b/g, " ar$1 ar $1 ")
    .replace(/\b([1-4])(?:st|nd|rd|th)\s*(?:year|yr)\b/g, "$1 year")
    .replace(/\b([12])(?:st|nd|rd|th)\s*(?:sem|semester)\b/g, "$1 semester")
    .replace(/\bsem\b/g, " semester");
  return norm
    .split(/[^a-z0-9\u0c00-\u0c7f]+/i)
    .map((t) => t.trim())
    // Keep single digits / roman numerals: "Criterion 4" vs "Criterion 5"
    // and "Criterion I" vs "Criterion II" must stay distinguishable.
    .filter((t) => (t.length > 1 || /^\d$/.test(t) || /^[ivx]$/i.test(t)) && !STOPWORDS.has(t));
}

function stem(t) {
  if (t.length <= 4) return t;
  if (t.endsWith("ies") && t.length > 5) return t.slice(0, -3) + "y";
  if (t.endsWith("sses")) return t.slice(0, -2);
  if (t.endsWith("ing") && t.length > 6) return t.slice(0, -3);
  if (t.endsWith("ed") && t.length > 5) return t.slice(0, -2);
  if (t.endsWith("es") && t.length > 5) return t.slice(0, -2);
  if (t.endsWith("s") && !t.endsWith("ss") && t.length > 4) return t.slice(0, -1);
  return t;
}

function lemmaTokens(s) {
  return tokenize(s).map(stem);
}

function levenshtein(a, b, max = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const dp = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) dp[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    let rowMin = dp[0];
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
      rowMin = Math.min(rowMin, dp[j]);
    }
    if (rowMin > max) return max + 1;
  }
  return dp[b.length];
}

const STATIC_TYPOS = {
  princpal: "principal", pricipal: "principal", principle: "principal", principal: "principal",
  faclty: "faculty", facuty: "faculty", facult: "faculty", fauclty: "faculty",
  placment: "placement", placemnt: "placement", palcement: "placement",
  hostle: "hostel", hostal: "hostel", hostell: "hostel",
  transprt: "transport", tranport: "transport", transpotation: "transport",
  admision: "admission", admissoin: "admission", admisions: "admissions",
  branches: "branches", baranches: "branches", brnaches: "branches",
  departmnt: "department", deparment: "department", deptartment: "department",
  enginering: "engineering", enginerring: "engineering",
  concact: "contact", contcat: "contact", contect: "contact",
  colelge: "college", collge: "college",
  reguation: "regulation", regualtion: "regulation",
  sylabus: "syllabus", syallbus: "syllabus", silabus: "syllabus",
  plcement: "placement", plcements: "placements",
  director: "director", direcor: "director", directer: "director",
  chairmain: "chairman", chairmen: "chairman",
  qualifcation: "qualification", qulification: "qualification",
  elgibility: "eligibility", eligibilty: "eligibility",
  scholarhip: "scholarship", scholorship: "scholarship",
  timtable: "timetable", timeable: "timetable",
  circualr: "circular", ciricular: "circular",
  reuslts: "results", ressults: "results", resuts: "result",
  fess: "fee", feess: "fees", timmings: "timings", timming: "timing",
  previus: "previous", libary: "library", percantage: "percentage",
  qestion: "question", quesion: "question", pepars: "papers", papres: "papers",
};

function damerauLevenshtein(a, b, max = 2) {
  const s = String(a || "");
  const t = String(b || "");
  if (s === t) return 0;
  const ls = s.length;
  const lt = t.length;
  if (Math.abs(ls - lt) > max) return max + 1;
  if (!ls) return lt;
  if (!lt) return ls;
  const dp = Array.from({ length: ls + 1 }, (_, i) => {
    const row = new Array(lt + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= lt; j++) dp[0][j] = j;
  for (let i = 1; i <= ls; i++) {
    for (let j = 1; j <= lt; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      // Adjacent transposition ("dbsm" -> "dbms") is one typo edit.
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[ls][lt] > max ? max + 1 : dp[ls][lt];
}

/**
 * Unique closest vocabulary token within typo distance, or null when the
 * token is already known, too short, numeric/regulation-shaped, or the
 * correction would be ambiguous. Used for subject-name typo tolerance
 * ("DBSM" -> "dbms", "databse" -> "database") without guessing.
 */
function closestVocabToken(token, vocab) {
  const t = String(token || "").toLowerCase();
  if (!t || !vocab || typeof vocab.has !== "function") return null;
  if (vocab.has(t)) return t;
  if (t.length < 4 || /^\d+$/.test(t) || /^ar\d+$/.test(t)) return null;
  const max = t.length >= 9 ? 2 : 1;
  let best = null;
  let bestD = max + 1;
  let ambiguous = false;
  for (const cand of vocab) {
    if (!cand || cand[0] !== t[0]) continue;
    if (Math.abs(cand.length - t.length) > max) continue;
    const d = damerauLevenshtein(t, cand, max);
    if (d < bestD) {
      best = cand;
      bestD = d;
      ambiguous = false;
    } else if (d === bestD && cand !== best) {
      ambiguous = true;
    }
  }
  return !ambiguous && best ? best : null;
}

function correctToken(token, vocab) {
  if (!token || token.length < 4) return token;
  if (STATIC_TYPOS[token]) return STATIC_TYPOS[token];
  if (!vocab || vocab.has(token)) return token;
  // Do not "correct" numbers or regulation codes.
  if (/^\d+$/.test(token) || /^ar\d+$/.test(token)) return token;
  let best = token;
  let bestScore = 99;
  const max = token.length >= 9 ? 2 : 1;
  for (const cand of vocab) {
    if (Math.abs(cand.length - token.length) > max) continue;
    if (cand[0] !== token[0]) continue;
    const d = damerauLevenshtein(token, cand, max);
    if (d < bestScore && d <= max) {
      bestScore = d;
      best = cand;
      if (d === 0) break;
    }
  }
  return best;
}

function correctQueryTokens(tokens, vocab) {
  return tokens.map((t) => correctToken(t, vocab));
}

function sectionForUrl(url, title = "") {
  const u = `${url} ${title}`.toLowerCase();
  if (/faculty\.php|faculty\//.test(u)) return "faculty";
  if (/principal|director|chairman|secretary|governingbody|boardofdirectors/.test(u)) return "leadership";
  if (/contact|footer/.test(u)) return "contact";
  if (/fee|onlinefeepayment/.test(u)) return "fees";
  if (/admission|cat-b|nri/.test(u)) return "admissions";
  if (/hostel/.test(u)) return "hostel";
  if (/transport/.test(u)) return "transport";
  if (/placement|tpc|recruit/.test(u)) return "placements";
  if (/library|lib/.test(u)) return "library";
  if (/btech|mtech|mba|mca|bba|bca|diploma|program|managementstudies|curriculum/.test(u)) return "programs";
  if (/departments|dept|cse|ece|eee|civil|mech|it\.php|csm|csd|csc|bsh/.test(u)) return "departments";
  if (/circular|notice|notification|event|news/.test(u)) return "circulars";
  if (/exam|result|timetable/.test(u)) return "examinations";
  if (/naac|nba|nirf|aicte|accreditation|autonomous|aqar/.test(u)) return "accreditation";
  if (/research|patent|publication|r&d|externalfunding/.test(u)) return "research";
  if (/hostel|sports|games|nss|ncc|safety|health|grievance|antiragging|wdc/.test(u)) return "campus";
  if (/iqac|committee|minutes|policy|governance|strategic/.test(u)) return "governance";
  if (/about|vision|mission|motto|institutional/.test(u)) return "about";
  if (/download|brochure|annualreport|audit|balance/.test(u)) return "downloads";
  if (/syllabus|regulation|curriculum/.test(u)) return "syllabus";
  return "general";
}

module.exports = {
  TELUGU_SUBS,
  TANGLISH_MAP,
  ABBREVIATIONS,
  BRANCH_ALIASES,
  STAFF_ROLE_ALIASES,
  SECTIONS,
  CONCEPTS,
  REGULATIONS,
  STOPWORDS,
  normalizeUnicode,
  applyTelugu,
  transliterateTelugu,
  applyTanglish,
  detectLanguage,
  normalizeQuery,
  tokenize,
  stem,
  lemmaTokens,
  levenshtein,
  damerauLevenshtein,
  closestVocabToken,
  correctToken,
  correctQueryTokens,
  sectionForUrl,
  phraseIn,
};
