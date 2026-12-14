# AITAM Chatbot Phase-0 Baseline Audit

Generated: 2026-12-14T21:24:00.969Z

Handler scenarios run locally with `DISABLE_LLM=1`; traffic logging redirected to a temporary directory. This measures deterministic KB/routing before changes. Production LLM measurement is reserved for final testing.

## Corpus reconciliation

- Crawl pages: 357 records / 357 unique URLs; thin (<150 chars): 1; JS-rendered: 1.
- PDF records with extracted text: 816; no-text records: 1; thin-text records: 0; catalog-only URLs not in PDF records: 1446; all discovered PDF URLs: 2284.
- Faculty profile PDF URLs discovered: 300; records with text: 289.
- Crawl failures: 88; excluded URLs: 2496; non-PDF excluded URLs: 814; other linked file URLs captured in page objects: 0.
- Image links present on pages: 263 unique URLs (page records preserve links; OCR/indexing of standalone images is Phase 1).

- Note: Crawl manifest says pdfIndexed=467, but data/crawl/pdfs.json now contains 817 records.
- Note: Coverage report generated on 2026-12-14 reported 519 downloaded + 1,458 catalog-only PDFs, while current files contain 817 PDF records and 1446 catalog-only URLs not present as PDF records.
- Note: KB manifest says pdfsDownloaded=817 and pdfsCatalogOnly=1446; pdf_catalog.json contains 1865 records.

### Failures by reason

- not-found: 64
- timeout: 9
- connection: 7
- forbidden: 3
- dns: 2
- file-too-large: 2
- other: 1

### Excluded non-PDF URLs by extension

- .doc: 328
- .jpg: 152
- .docx: 124
- .zip: 69
- .php: 57
- .rar: 45
- .xls: 27
- .xlsx: 7
- .jpeg: 3
- .png: 1
- .pptx: 1

### Discovered URLs by extension

- .pdf: 2284
- .doc: 328
- .jpg: 152
- .docx: 124
- .zip: 69
- .php: 57
- .rar: 45
- .xls: 27
- .xlsx: 7
- .jpeg: 3
- .png: 1
- .pptx: 1

## Previous misses from traffic log

- Events scanned: 7550; direct miss groups: 30; traffic-summary groups: 8.

- xyzzy nonsense qq — count 13, lowConfidence 11, noSource 5, modes {"clarify":5,"llm":3,"no-data":5}
- professors database subject — count 7, lowConfidence 0, noSource 0, modes {"llm":3,"entity":4}
- Kiran sir details — count 5, lowConfidence 5, noSource 0, modes {"clarify":5}
- zzzzqq unknownpersonxyz — count 5, lowConfidence 5, noSource 3, modes {"extractive":2,"no-data":3}
- Kiran Kumar — count 4, lowConfidence 4, noSource 0, modes {"clarify":4}
- 1-1 resuts — count 3, lowConfidence 0, noSource 0, modes {"llm":3}
- canteen prices list — count 3, lowConfidence 0, noSource 0, modes {"llm":3}
- Database Management Systems faculty — count 3, lowConfidence 0, noSource 0, modes {"entity":3}
- EAPCET cutoff — count 3, lowConfidence 0, noSource 0, modes {"llm":3}
- hall ticket — count 3, lowConfidence 0, noSource 0, modes {"llm":3}
- lateral entry — count 3, lowConfidence 0, noSource 0, modes {"llm":3}
- wifi campus — count 3, lowConfidence 0, noSource 0, modes {"llm":3}
- admission last date — count 2, lowConfidence 0, noSource 0, modes {"llm":2}
- cafeteria menu today — count 2, lowConfidence 0, noSource 0, modes {"llm":2}
- convener quota — count 2, lowConfidence 0, noSource 0, modes {"llm":2}
- EAPCET code enta — count 2, lowConfidence 0, noSource 0, modes {"llm":2}
- hostel room rent in nearby lodge — count 2, lowConfidence 0, noSource 0, modes {"llm":2}
- k.srinivasarao — count 2, lowConfidence 2, noSource 0, modes {"clarify":2}
- xyzabcd — count 2, lowConfidence 2, noSource 1, modes {"extractive":1,"no-data":1}
- AR20 regulations — count 1, lowConfidence 0, noSource 0, modes {"llm":1}
- CSE faculty names list — count 1, lowConfidence 1, noSource 1, modes {"error-fallback":1}
- How does the library support students preparing for competitive exams? — count 1, lowConfidence 0, noSource 0, modes {"llm":1}
- How many faculty members are in CSE? — count 1, lowConfidence 1, noSource 1, modes {"error-fallback":1}
- mid 1 papers ece — count 1, lowConfidence 0, noSource 0, modes {"llm":1}
- NAAC rating — count 1, lowConfidence 0, noSource 0, modes {"llm":1}
- office timings — count 1, lowConfidence 0, noSource 0, modes {"llm":1}
- regular supplementary meaning — count 1, lowConfidence 0, noSource 0, modes {"llm":1}
- supplementary exam fee — count 1, lowConfidence 0, noSource 0, modes {"llm":1}
- syllabus PDF — count 1, lowConfidence 0, noSource 0, modes {"llm":1}
- tuition fee waiver — count 1, lowConfidence 0, noSource 0, modes {"llm":1}

## Deterministic handler baseline

| Scenario | Mode | Conf | Blank | No-data | Clarify | Sources | Papers | Latency ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| acceptance: dr b kiran kumar | entity | 0.94 | no | no | no | 2 | 0 | 114 |
| acceptance: kiran kumar sir | clarify | 0.45 | no | no | yes | 3 | 0 | 18 |
| acceptance: B Kiran Kumar cse | entity | 0.94 | no | no | no | 2 | 6 | 48 |
| acceptance: Telugu Kiran Kumar | no-data | 0.25 | no | yes | no | 1 | 0 | 25 |
| acceptance: joined dr.b.kirankumar | entity | 0.94 | no | no | no | 2 | 0 | 17 |
| acceptance: bare Kiran Kumar | clarify | 0.45 | no | no | yes | 3 | 0 | 20 |
| followup: subjects after person | entity | 0.94 | no | no | no | 2 | 0 | 24 |
| followup: papers after person | entity | 0.94 | no | no | no | 2 | 6 | 31 |
| compound: DBMS teacher + paper | clarify | 0.45 | no | no | yes | 3 | 6 | 39 |
| one-word: faculty | extractive | 0.45 | no | no | yes | 3 | 0 | 22 |
| one-word: hod | extractive | 0.45 | no | no | no | 3 | 0 | 17 |
| one-word: fos question papers | papers-direct | 0.85 | no | no | no | 1 | 1 | 23 |
| one-word: dbms | extractive | 0.36 | no | no | no | 3 | 0 | 17 |
| one-word: principal | entity | 0.92 | no | no | no | 1 | 0 | 16 |
| one-word: fees | entity | 0.9 | no | no | no | 3 | 0 | 21 |
| one-word: hostel | entity | 0.84 | no | no | no | 1 | 0 | 20 |
| one-word: bus | entity | 0.84 | no | no | no | 3 | 0 | 16 |
| one-word: placements | entity | 0.84 | no | no | no | 3 | 0 | 17 |
| one-word: silver jubilee | extractive | 0.45 | no | no | no | 3 | 0 | 17 |
| followup: MFCS papers | papers-direct | 0.85 | no | no | no | 3 | 4 | 21 |
| followup: show page 2 | papers-direct | 0.85 | no | no | no | 3 | 4 | 22 |
| followup: download PDF | papers-direct | 0.85 | no | no | no | 3 | 4 | 25 |
| previous failure: CSE faculty names list | entity | 0.88 | no | no | no | 1 | 0 | 29 |
| previous failure: how many CSE faculty | entity | 0.88 | no | no | no | 1 | 0 | 30 |
| messy: eligibility Tanglish | entity | 0.85 | no | no | no | 2 | 0 | 17 |
| messy: all-years syllabus | syllabus-direct | 0.8 | no | no | no | 2 | 0 | 499 |
| messy: DBMS units | syllabus-direct | 0.8 | no | no | no | 1 | 0 | 64 |
| gibberish | no-data | 0.25 | no | yes | no | 1 | 0 | 16 |
| previous miss: professors database subject | entity | 0.8 | no | no | no | 3 | 0 | 29 |
| previous miss: Kiran sir details | clarify | 0.45 | no | no | yes | 3 | 0 | 15 |
| previous miss: zzzzqq unknownpersonxyz | no-data | 0.25 | no | yes | no | 1 | 0 | 16 |
| previous miss: 1-1 resuts | papers-direct | 0.85 | no | no | no | 3 | 6 | 28 |
| previous miss: canteen prices list | extractive | 0.45 | no | no | no | 3 | 0 | 17 |
| previous miss: Database Management Systems faculty | entity | 0.8 | no | no | no | 3 | 0 | 36 |
| previous miss: EAPCET cutoff | extractive | 0.45 | no | no | no | 3 | 0 | 18 |
| previous miss: hall ticket | extractive | 0.45 | no | no | no | 3 | 0 | 17 |
| previous miss: lateral entry | extractive | 0.45 | no | no | no | 3 | 0 | 16 |
| previous miss: wifi campus | extractive | 0.45 | no | no | no | 3 | 0 | 17 |
| previous miss: admission last date | extractive | 0.45 | no | no | no | 3 | 0 | 18 |
| previous miss: cafeteria menu today | extractive | 0.45 | no | no | no | 3 | 0 | 16 |
| previous miss: convener quota | extractive | 0.45 | no | no | no | 3 | 0 | 18 |
| previous miss: EAPCET code enta | extractive | 0.45 | no | no | no | 3 | 0 | 18 |
| previous miss: hostel room rent in nearby lodge | extractive | 0.45 | no | no | no | 3 | 0 | 18 |
| previous miss: k.srinivasarao | clarify | 0.45 | no | no | yes | 3 | 0 | 15 |
| previous miss: xyzabcd | no-data | 0.25 | no | yes | no | 1 | 0 | 15 |
| previous miss: AR20 regulations | papers-direct | 0.85 | no | no | no | 3 | 6 | 38 |
| previous miss: How does the library support students preparing for competitive exams? | extractive | 0.45 | no | no | no | 3 | 0 | 25 |
| previous miss: mid 1 papers ece | papers-direct | 0.85 | no | no | no | 3 | 6 | 37 |
| previous miss: NAAC rating | entity | 0.86 | no | no | no | 2 | 0 | 17 |

## Scenario reply previews

### acceptance: dr b kiran kumar

- Turns: ["dr b kiran kumar"]
- Mode: entity; confidence: 0.94; sources: https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf, https://adityatekkali.edu.in/csmfaculty.php

**Dr. Boddepalli Kiran Kumar** — Professor, CSE (Artificial Intelligence & Machine Learning) (CSM).
Employee ID: A5AIML00T20
Qualification: QUALIFICATION BOARD / UNIVERSITY DIVISION YEAR Ph. D(CSE) ANU, Nagarjuna Nagar - 2021 M. Tech (CSE) Andhra University, Visakhapatnam FIRST Class 2008 B. Tech JNTUH, Hyderabad SECOND Class 2004
Experience: 17 Years
Joined AITAM: 07-05-2025
Areas of interest: 1. Formal Languages and Automata Theory 2. Compiler Design 3. Computer Organization and Architecture 4. Operating Systems 5. Data structures 6. Computer networks Ph.D Guiding: 02 Academic Projects Guided: i) Masters Projects 05 ii) Bachelor Projects 24 Memberships of Professional Societies: ISTE, CSI , IE, IAENG
Responsibilities: 1. NBA Department Coordinator 2. NAAC C-1 Coordinator 3. Exam cell Incharge
Publications: Total journal publications - 11 (SCOPUS-08, SCI-05) Conference publications - 03

### acceptance: kiran kumar sir

- Turns: ["kiran kumar sir"]
- Mode: clarify; confidence: 0.45; sources: https://adityatekkali.edu.in/faculty/profiles/cse/A5CSE00T105.pdf, https://adityatekkali.edu.in/csefaculty.php, https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf

I found 6 faculty matching "kiran kumar sir". Which person did you mean?
• Mr. VanapalliKiran Kumar — Assistant Professor, Computer Science & Engineering (CSE)
• Dr. Boddepalli Kiran Kumar — Professor, CSE (Artificial Intelligence & Machine Learning) (CSM)
• Dr. Kiran Kumar Patro — Associate Professor, Electronics & Communication Engineering (ECE)
• Dr. KIRAN KUMAR KALYANA — Professor, Electrical & Electronics Engineering (EEE)
• Dr.R.Santhi Kumar — Professor & Dean (SA), Basic Sciences & Humanities (BSH)
• Dr. Santhosh Kumar Alla — Professor / Asst. HoD, Basic Sciences & Humanities (BSH)

### acceptance: B Kiran Kumar cse

- Turns: ["B Kiran Kumar cse"]
- Mode: entity; confidence: 0.94; sources: https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf, https://adityatekkali.edu.in/csmfaculty.php

**Dr. Boddepalli Kiran Kumar** — Professor, CSE (Artificial Intelligence & Machine Learning) (CSM).
Employee ID: A5AIML00T20
Qualification: QUALIFICATION BOARD / UNIVERSITY DIVISION YEAR Ph. D(CSE) ANU, Nagarjuna Nagar - 2021 M. Tech (CSE) Andhra University, Visakhapatnam FIRST Class 2008 B. Tech JNTUH, Hyderabad SECOND Class 2004
Experience: 17 Years
Joined AITAM: 07-05-2025
Areas of interest: 1. Formal Languages and Automata Theory 2. Compiler Design 3. Computer Organization and Architecture 4. Operating Systems 5. Data structures 6. Computer networks Ph.D Guiding: 02 Academic Projects Guided: i) Masters Projects 05 ii) Bachelor Projects 24 Memberships of Professional Societies: ISTE, CSI , IE, IAENG
Responsibilities: 1. NBA Department Coordinator 2. NAAC C-1 Coordinator 3. Exam cell Incharge
Publications: Total journal publications - 11 (SCOPUS-08, SCI-05) Conference publications - 03

### acceptance: Telugu Kiran Kumar

- Turns: ["కిరణ్ కుమార్"]
- Mode: no-data; confidence: 0.25; sources: https://adityatekkali.edu.in/contact.php

I could not find a clear answer to this on the AITAM website right now.
• Try asking about admissions, fees, programmes, departments, faculty, hostel, transport, placements, exams or contact details.
• AITAM office: 92466 57913 / 94401 21465
Source: https://adityatekkali.edu.in/contact.php

### acceptance: joined dr.b.kirankumar

- Turns: ["dr.b.kirankumar"]
- Mode: entity; confidence: 0.94; sources: https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf, https://adityatekkali.edu.in/csmfaculty.php

**Dr. Boddepalli Kiran Kumar** — Professor, CSE (Artificial Intelligence & Machine Learning) (CSM).
Employee ID: A5AIML00T20
Qualification: QUALIFICATION BOARD / UNIVERSITY DIVISION YEAR Ph. D(CSE) ANU, Nagarjuna Nagar - 2021 M. Tech (CSE) Andhra University, Visakhapatnam FIRST Class 2008 B. Tech JNTUH, Hyderabad SECOND Class 2004
Experience: 17 Years
Joined AITAM: 07-05-2025
Areas of interest: 1. Formal Languages and Automata Theory 2. Compiler Design 3. Computer Organization and Architecture 4. Operating Systems 5. Data structures 6. Computer networks Ph.D Guiding: 02 Academic Projects Guided: i) Masters Projects 05 ii) Bachelor Projects 24 Memberships of Professional Societies: ISTE, CSI , IE, IAENG
Responsibilities: 1. NBA Department Coordinator 2. NAAC C-1 Coordinator 3. Exam cell Incharge
Publications: Total journal publications - 11 (SCOPUS-08, SCI-05) Conference publications - 03

### acceptance: bare Kiran Kumar

- Turns: ["Kiran Kumar"]
- Mode: clarify; confidence: 0.45; sources: https://adityatekkali.edu.in/faculty/profiles/cse/A5CSE00T105.pdf, https://adityatekkali.edu.in/csefaculty.php, https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf

I found 6 faculty matching "Kiran Kumar". Which person did you mean?
• Mr. VanapalliKiran Kumar — Assistant Professor, Computer Science & Engineering (CSE)
• Dr. Boddepalli Kiran Kumar — Professor, CSE (Artificial Intelligence & Machine Learning) (CSM)
• Dr. Kiran Kumar Patro — Associate Professor, Electronics & Communication Engineering (ECE)
• Dr. KIRAN KUMAR KALYANA — Professor, Electrical & Electronics Engineering (EEE)
• Dr.R.Santhi Kumar — Professor & Dean (SA), Basic Sciences & Humanities (BSH)
• Dr. Santhosh Kumar Alla — Professor / Asst. HoD, Basic Sciences & Humanities (BSH)

### followup: subjects after person

- Turns: ["dr b kiran kumar","subjects"]
- Mode: entity; confidence: 0.94; sources: https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf, https://adityatekkali.edu.in/csmfaculty.php

**Dr. Boddepalli Kiran Kumar** — Professor, CSE (Artificial Intelligence & Machine Learning) (CSM).
Employee ID: A5AIML00T20
Qualification: QUALIFICATION BOARD / UNIVERSITY DIVISION YEAR Ph. D(CSE) ANU, Nagarjuna Nagar - 2021 M. Tech (CSE) Andhra University, Visakhapatnam FIRST Class 2008 B. Tech JNTUH, Hyderabad SECOND Class 2004
Experience: 17 Years
Joined AITAM: 07-05-2025
Areas of interest: 1. Formal Languages and Automata Theory 2. Compiler Design 3. Computer Organization and Architecture 4. Operating Systems 5. Data structures 6. Computer networks Ph.D Guiding: 02 Academic Projects Guided: i) Masters Projects 05 ii) Bachelor Projects 24 Memberships of Professional Societies: ISTE, CSI , IE, IAENG
Responsibilities: 1. NBA Department Coordinator 2. NAAC C-1 Coordinator 3. Exam cell Incharge
Publications: Total journal publications - 11 (SCOPUS-08, SCI-05) Conference publications - 03

### followup: papers after person

- Turns: ["dr b kiran kumar","papers"]
- Mode: entity; confidence: 0.94; sources: https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf, https://adityatekkali.edu.in/csmfaculty.php

**Dr. Boddepalli Kiran Kumar** — Professor, CSE (Artificial Intelligence & Machine Learning) (CSM).
Employee ID: A5AIML00T20
Qualification: QUALIFICATION BOARD / UNIVERSITY DIVISION YEAR Ph. D(CSE) ANU, Nagarjuna Nagar - 2021 M. Tech (CSE) Andhra University, Visakhapatnam FIRST Class 2008 B. Tech JNTUH, Hyderabad SECOND Class 2004
Experience: 17 Years
Joined AITAM: 07-05-2025
Areas of interest: 1. Formal Languages and Automata Theory 2. Compiler Design 3. Computer Organization and Architecture 4. Operating Systems 5. Data structures 6. Computer networks Ph.D Guiding: 02 Academic Projects Guided: i) Masters Projects 05 ii) Bachelor Projects 24 Memberships of Professional Societies: ISTE, CSI , IE, IAENG
Responsibilities: 1. NBA Department Coordinator 2. NAAC C-1 Coordinator 3. Exam cell Incharge
Publications: Total journal publications - 11 (SCOPUS-08, SCI-05) Conference publications - 03

### compound: DBMS teacher + paper

- Turns: ["who teaches DBMS in CSE 3-2 and where is last year's paper"]
- Mode: clarify; confidence: 0.45; sources: https://adityatekkali.edu.in/faculty/profiles/cse/A5CSE0NT37.pdf, https://adityatekkali.edu.in/csefaculty.php, https://adityatekkali.edu.in/faculty/profiles/cse/A5CSE00T67.pdf

I found 6 faculty matching "who teaches DBMS in CSE 3-2 and where is last year's paper". Which person did you mean?
• S.Aruna — Assistant Professor, Computer Science & Engineering (CSE)
• Surya Pavan Kumar Gudla — Assistant Professor, Computer Science & Engineering (CSE)
• Dr N S R Phanindra Kumar — Associate Professor, Computer Science & Engineering (CSE)
• of Refereed Journal National / International Title of the Paper Year of — Professor & HOD, Computer Science & Engineering (CSE)
• Kalyan Savalapurapu — Assistant Professor, CSE (Data Science) (CSD)
• JAYAVARDHANARAO SAHUKARU — Assistant Professor, CSE (Data Science) (CSD)
Verified question papers found:
• Database Management Systems (23CST208) — CSE, 2025-26, Regular & Supplementary
• Database Management Systems (23CST208) — CSE, 2025-26, Supplementary
• Database Management Systems (23CST208) — CSE, 2025-26, Regular & Supplementary


### one-word: faculty

- Turns: ["faculty"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/faculty/bsh.pdf, https://adityatekkali.edu.in/faculty.php, https://adityatekkali.edu.in/itfaculty.php

PDF document: Faculty.
Source: https://adityatekkali.edu.in/faculty/bsh.pdf

### one-word: hod

- Turns: ["hod"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/csd.php, https://adityatekkali.edu.in/departments.php, https://adityatekkali.edu.in/csc.php

Department of CSD: department overview, intake, HOD, programmes and faculty. Department of CSD Home Academics Department of CSD Department of Data Science Students Intake 120 Head of the Department Dr.
• Academics Department of CSD Department of Data Science Students Intake 120 Head of the Department Dr.
Source: https://adityatekkali.edu.in/csd.php

### one-word: fos question papers

- Turns: ["fos question papers"]
- Mode: papers-direct; confidence: 0.85; sources: https://sashi299.github.io/aitam-qp-data/papers/qp_b0f5d630576ac3ab/paper.pdf

Here is the matching question paper I found:
• Free Open Source Software (18CST204) — CSE/IT, II-I, AR18, 2025-26, Supplementary | Pages: 1
Use the paper card below to preview the page image(s) and open the original PDF.

### one-word: dbms

- Turns: ["dbms"]
- Mode: extractive; confidence: 0.36; sources: https://adityatekkali.edu.in/accreditationsapprovals.php, https://adityatekkali.edu.in/circulars/DBS CAMPUS HACK CIRCULAR.pdf, https://adityatekkali.edu.in/naac.php

Accreditations / Approvals Home Quick Links Accreditations / Approvals AITAM Accreditations / Approvals Autonomous Cycle-1 Cycle-2 Cycle-3 National Board of Accreditation (NBA) Cycle-1 Cycle-2 Cycle-3 Cycle-4 Cycle-5 Cycle-6 Cycle-7 Cycle-8 All India Council for Technical Education (AICTE) 2001-2002…
Source: https://adityatekkali.edu.in/accreditationsapprovals.php

### one-word: principal

- Turns: ["principal"]
- Mode: entity; confidence: 0.92; sources: https://adityatekkali.edu.in/contact.php

PRINCIPAL: **A.S.Srinivasa Rao** — phone 94401 21465, email principal@adityatekkali.edu.in.
Source: https://adityatekkali.edu.in/contact.php

### one-word: fees

- Turns: ["fees"]
- Mode: entity; confidence: 0.9; sources: https://adityatekkali.edu.in/collegefee.php, https://adityatekkali.edu.in/downloads/Hostel Fee Hike 02-06-2014.pdf, https://adityatekkali.edu.in/Fees.php

AITAM fee structure:
• B.Tech (4 years): A-category ₹79,600
• BBA (3 years): A-category ₹18,600
• BCA (3 years): A-category ₹18,600
• MBA (2 years): A-category ₹41,600: B-category ₹65,000
• MCA (2 years): A-category ₹35,000
• M.Tech (2 years): A-category ₹90,000: B-category ₹60,000
Source: https://adityatekkali.edu.in/collegefee.php

### one-word: hostel

- Turns: ["hostel"]
- Mode: entity; confidence: 0.84; sources: https://adityatekkali.edu.in/hostels.php

AITAM hostel facilities:
• Our Institute has on-campus boarding houses for boys and girls separately, provided with all the amenities to ensure utmost comfort and convenience to the inmates.
• For the continuation of education, learning and practice, the hostels are provided with Internet facility round the clock.
• Uninterrupted power and aqua guard water supply is assured on the campus with the help of a heavy-duty Power Generator.
Source: https://adityatekkali.edu.in/hostels.php

### one-word: bus

- Turns: ["bus"]
- Mode: entity; confidence: 0.84; sources: https://adityatekkali.edu.in/transport.php, https://adityatekkali.edu.in/downloads/Transport 24-06-2014.pdf, https://adityatekkali.edu.in/autonomous/EEE%20M.Tech%20Sylabus%20AR%20-16.pdf

AITAM transport:
• College buses cover: Srikakulam, Tekkali, Palasa, Amadalavalasa, Singupuram, Komanapalli, Pathapatnam, Rajam, Narasannapeta, Parlakimudi, Sompeta, Palakonda, Haripuram, Challapeta, Ranastalam, Nandigam.
• Transport contact: 97010 57490 / 73962 49250 / 93906 20307
Source: https://adityatekkali.edu.in/transport.php

### one-word: placements

- Turns: ["placements"]
- Mode: entity; confidence: 0.84; sources: https://adityatekkali.edu.in/placements.php, https://adityatekkali.edu.in/Files/placements/PLACEMENTS-2025-26.pdf, https://adityatekkali.edu.in/Files/placements/PLACEMENTS-2024-25.pdf

AITAM placements:
• 2026: 800+ students placed
• Recruiters include Infosys, Wipro, TCS
• The Training & Placement Cell handles training, internships and campus recruitment.
Source: https://adityatekkali.edu.in/placements.php

### one-word: silver jubilee

- Turns: ["silver jubilee"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/circulars/2026/12/07122601.pdf, https://adityatekkali.edu.in/programs.php, https://adityatekkali.edu.in/mbastaff.php

aitam Approvedby AICTE,NewDelhi AffiliatedtoJNTUGV-VIZIANAGARAM AccreditedbyNBA(UG:CSE,ECE,EEE,MEC,CIV,INF&PG:MBA) 25 altam Accredited by NAAC(UGC)withA+Grade ADITYAINSTITUTEOF Recognised by UGCunder section 2(f)&12(B) TEQIPParticipated College TECHNOLOGYANDMANAGEMENT SILVER JUBILEE Recognised by Scientific&Industrial…
Source: https://adityatekkali.edu.in/circulars/2026/12/07122601.pdf

### followup: MFCS papers

- Turns: ["MFCS papers"]
- Mode: papers-direct; confidence: 0.85; sources: https://sashi299.github.io/aitam-qp-data/papers/qp_684308b7e22bb67e/paper.pdf, https://sashi299.github.io/aitam-qp-data/papers/qp_10e906b532a34ac9/paper.pdf, https://sashi299.github.io/aitam-qp-data/papers/qp_771ff28c5bfa78f1/paper.pdf

Here are the matching question papers I found:
• MATHEMATICAL FOUNDATION TO COMPUTER SCIENCE (25BCA1006) — BCA, I-II, AR25, 2026-27, Regular | Pages: 1
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2025-26, Supplementary | Pages: 2
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2025-26, Regular & Supplementary | Pages: 2
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2024-25, Supplementary | Pages: 2
Use the paper card below to preview the page image(s) and open the original PDF.

### followup: show page 2

- Turns: ["MFCS papers","show page 2"]
- Mode: papers-direct; confidence: 0.85; sources: https://sashi299.github.io/aitam-qp-data/papers/qp_684308b7e22bb67e/paper.pdf, https://sashi299.github.io/aitam-qp-data/papers/qp_10e906b532a34ac9/paper.pdf, https://sashi299.github.io/aitam-qp-data/papers/qp_771ff28c5bfa78f1/paper.pdf

Here are the matching question papers I found:
• MATHEMATICAL FOUNDATION TO COMPUTER SCIENCE (25BCA1006) — BCA, I-II, AR25, 2026-27, Regular | Pages: 1
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2025-26, Supplementary | Pages: 2
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2025-26, Regular & Supplementary | Pages: 2
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2024-25, Supplementary | Pages: 2
Use the paper card below to preview the page image(s) and open the original PDF.

### followup: download PDF

- Turns: ["MFCS papers","download PDF"]
- Mode: papers-direct; confidence: 0.85; sources: https://sashi299.github.io/aitam-qp-data/papers/qp_684308b7e22bb67e/paper.pdf, https://sashi299.github.io/aitam-qp-data/papers/qp_10e906b532a34ac9/paper.pdf, https://sashi299.github.io/aitam-qp-data/papers/qp_771ff28c5bfa78f1/paper.pdf

Here are the matching question papers I found:
• MATHEMATICAL FOUNDATION TO COMPUTER SCIENCE (25BCA1006) — BCA, I-II, AR25, 2026-27, Regular | Pages: 1
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2025-26, Supplementary | Pages: 2
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2025-26, Regular & Supplementary | Pages: 2
• Mathematical Foundation in Computer Science (23CST202) — CSE/IT, II-I, AR23, 2024-25, Supplementary | Pages: 2
Use the paper card below to preview the page image(s) and open the original PDF.

### previous failure: CSE faculty names list

- Turns: ["CSE faculty names list"]
- Mode: entity; confidence: 0.88; sources: https://adityatekkali.edu.in/csefaculty.php

CSE has **50 faculty members**; HOD: **Dr T. Ravikumar**.
• Dr. Chappa Ramesh — Professor & Dean(IQAC)
• Dr. U. D. PRASAN — Professor & Dean(D & P)
• Dr. G. Prasanna Lakshmi — Professor & Dean (Admin)
• of Refereed Journal National / International Title of the Paper Year of — Professor & HOD
• Dr T. Ravikumar — Professor & Asst.HOD (A)
• Dr.T Panduranga Vital — Professor
• Dr. M. JAYANTHI RAO — Professor
• Dr.Goddu Ramakrishna — Professor
• Dr. Eswara Rao Koppala — Associate Professor
• Dr N S R Phanindra Kumar — Associate Professor
• Promod Kumar Sahu — Associate Professor
• Rachakonda Srinivas — Associate Professor & Assoc Co-ordinator (IQAC)
• T. Chalapathi Rao — Sr.Asst.Professor
• Bendalam Vijay — Sr.Asst.Professor
• Ch. Ravi Kishore — Sr.Asst. Professor
• Sri.Bandaru Ramesh — Assistant Professor
• …and 34 more
Source: https://adityatekkali.edu.in/cse.php

### previous failure: how many CSE faculty

- Turns: ["How many faculty members are in CSE?"]
- Mode: entity; confidence: 0.88; sources: https://adityatekkali.edu.in/csefaculty.php

CSE has **50 faculty members**; HOD: **Dr T. Ravikumar**.
• Dr. Chappa Ramesh — Professor & Dean(IQAC)
• Dr. U. D. PRASAN — Professor & Dean(D & P)
• Dr. G. Prasanna Lakshmi — Professor & Dean (Admin)
• of Refereed Journal National / International Title of the Paper Year of — Professor & HOD
• Dr T. Ravikumar — Professor & Asst.HOD (A)
• Dr.T Panduranga Vital — Professor
• Dr. M. JAYANTHI RAO — Professor
• Dr.Goddu Ramakrishna — Professor
• Dr. Eswara Rao Koppala — Associate Professor
• Dr N S R Phanindra Kumar — Associate Professor
• Promod Kumar Sahu — Associate Professor
• Rachakonda Srinivas — Associate Professor & Assoc Co-ordinator (IQAC)
• T. Chalapathi Rao — Sr.Asst.Professor
• Bendalam Vijay — Sr.Asst.Professor
• Ch. Ravi Kishore — Sr.Asst. Professor
• Sri.Bandaru Ramesh — Assistant Professor
• …and 34 more
Source: https://adityatekkali.edu.in/cse.php

### messy: eligibility Tanglish

- Turns: ["eligible avvalante entha percentage"]
- Mode: entity; confidence: 0.85; sources: https://adityatekkali.edu.in/admissions.php, https://adityatekkali.edu.in/admissions_nri.php

AITAM admission eligibility:
• Free-seat / Category-A (counselling) admission is allotted through the AP EAPCET counselling process based on entrance rank — the AITAM admissions page does not publish a single minimum percentage cutoff for this route, so eligibility depends on your EAPCET rank and the counselling schedule/closing ranks for that year.
• Category-B NRI seats: the official NRI admissions page states candidates must have passed the qualifying examination with not less than 50% marks in the prescribed group subjects, or 50% aggregate marks, or a CGPA equivalent to 5 on a 10-point scale (this page references the AICTE/affiliation intake for AY 2022-23, so confirm the current year's notification).
• Admission procedure, counselling and category details are on the Admissions page linked below.
• For the current year's exact criteria, contact the admissions office: AITAM office: 9

### messy: all-years syllabus

- Turns: ["all 4 years CSE syllabus"]
- Mode: syllabus-direct; confidence: 0.8; sources: https://adityatekkali.edu.in/Files/Autonomous/AR-25_CSE.pdf, https://adityatekkali.edu.in/autonomous/AR18-B.Tech-CSE-%20III%20YEAR%20SYLLABUS-FINAL-09.3.20.pdf

Subjects for CSE all years (from the official syllabus document):
I Year I Semester:
• Induction Program Weeks (25MCS101)
• Communicative English (25BHT101)
• Linear Algebra & Calculus (25BHT102)
• Chemistry (25BHT106)
• Computer Programming (25EST106)
• IT Workshop (25ESL106)
• Communicative English Lab (25BHL101)
• Chemistry Lab (25BHL104)
• Computer Programming Lab (25ESL105)
• Health and Wellness, Yoga and Sports (25MCS103)
I Year II Semester:
• Differential Equations and Vector Calculus (25BHT103)
• Engineering Physics (25BHT104)
• Data Structures (25CST101)
• Basic Electrical and Electronics Engineering (25EST102)
• CAED Lab (25ESL103)
• Data Structures Lab (25CSL101)
• Engineering Physics Lab (25BHL102)
• AI Tools Lab (25CSL102)
• Basic Electrical and Electronics Engineering Lab (25ESL102)
• NSS/NCC/Scouts &Guides/Community Service (25MCS102)
• Design Thinking and Sustainable Deve

### messy: DBMS units

- Turns: ["DBMS units"]
- Mode: syllabus-direct; confidence: 0.8; sources: https://adityatekkali.edu.in/Files/Autonomous/AR-25_CSE.pdf

Units for Database Management Systems (from the official syllabus document, page 52):
UNIT-I: Introduction: Database Systems versus file Systems, Database System Applications, Purpose of Database Systems, View of Data, Database Design, Da tabase Engine, Database and Application Architecture, Database Users and Administrators. (Korth) SQL: Overview of the SQL Query Language, Data Types, Data Definition Language,
UNIT-II: Relational Model: Structure of Relational Database, Database Schema, Keys, Schema Diagrams. Relational Algebra: Select Operation, Project Operation, Composition of Relational Operations, Cartesian-Product Operation, Join Operation, Set Operations, (Korth) SQL: Integrity Constraints, Set Operations, Groupby and Having, 
UNIT-III: Database Design Using the E -R Model: Overview of the Design Process, The Entity Relationship Model, Complex Attributes, Mapping Cardinalities. (

### gibberish

- Turns: ["xyzzy nonsense qq"]
- Mode: no-data; confidence: 0.25; sources: https://adityatekkali.edu.in/contact.php

I could not find a clear answer to this on the AITAM website right now.
• Try asking about admissions, fees, programmes, departments, faculty, hostel, transport, placements, exams or contact details.
• AITAM office: 92466 57913 / 94401 21465
Source: https://adityatekkali.edu.in/contact.php

### previous miss: professors database subject

- Turns: ["professors database subject"]
- Mode: entity; confidence: 0.8; sources: https://adityatekkali.edu.in/Files/Faculty/IT/profiles/A5INT00T35.pdf, https://adityatekkali.edu.in/csmfaculty.php, https://adityatekkali.edu.in/Files/Faculty/IT/profiles/A5INT00T58.pdf

Faculty whose official profiles list Database related interests: 
• **D. R. RAJ** — Assistant Professor — CSM (AI & ML) (A5INT00T35)
• **M. Varalakshmi** — Assistant Professor — CSE (A5INT00T58)
• **Laxman Rao Maredla** — Assistant Professor — CSD (Data Science) (A5CSD00T05)
• **JAYAVARDHANARAO SAHUKARU** — Assistant Professor — CSD (Data Science) (A5CSE00T91)
• **Dr.Smita Rani Sahu** — Associate Professor — CSD (Data Science) (A5INT00T29)
• **Dr. Naresh Tangudu** — Professor & HOD — CSD (Data Science) (A5INT00T31)
Note: listing a subject as an area of interest is not the same as an official course allocation. I could not find an official document assigning who teaches Database to a specific branch/batch, so please confirm the timetable/allocation with the department office (AITAM office: 92466 57913 / 94401 21465).

### previous miss: Kiran sir details

- Turns: ["Kiran sir details"]
- Mode: clarify; confidence: 0.45; sources: https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T20.pdf, https://adityatekkali.edu.in/csmfaculty.php, https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T11.pdf

I found 5 faculty matching "Kiran sir details". Which person did you mean?
• Dr. Boddepalli Kiran Kumar — Professor, CSE (Artificial Intelligence & Machine Learning) (CSM)
• Nemalapuri Saikiran — Assistant Professor, CSE (Artificial Intelligence & Machine Learning) (CSM)
• Dr. Kiran Kumar Patro — Associate Professor, Electronics & Communication Engineering (ECE)
• Dr. KIRAN KUMAR KALYANA — Professor, Electrical & Electronics Engineering (EEE)
• Mr. VanapalliKiran Kumar — Assistant Professor, Computer Science & Engineering (CSE)

### previous miss: zzzzqq unknownpersonxyz

- Turns: ["zzzzqq unknownpersonxyz"]
- Mode: no-data; confidence: 0.25; sources: https://adityatekkali.edu.in/contact.php

I could not find a clear answer to this on the AITAM website right now.
• Try asking about admissions, fees, programmes, departments, faculty, hostel, transport, placements, exams or contact details.
• AITAM office: 92466 57913 / 94401 21465
Source: https://adityatekkali.edu.in/contact.php

### previous miss: 1-1 resuts

- Turns: ["1-1 resuts"]
- Mode: papers-direct; confidence: 0.85; sources: https://adityatekkali.edu.in/Files/Autonomous/AR-20_Syllabus%20Book_15-05-2023.pdf, https://adityatekkali.edu.in/autonomous/ECE%20AR-13%20SYLLABUS.pdf, https://adityatekkali.edu.in/autonomous/ECE%20AR-16%20SYLLABUS.pdf

Here are the matching question papers I found:
• AR-20 — I-I, AR-20
• AR-13 — I-I, AR-13
• AR-16 — I-I, AR-16
• AR-18 — I-I, AR-18
Use the paper card below to preview the page image(s) and open the original PDF.

### previous miss: canteen prices list

- Turns: ["canteen prices list"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/environmental_sustainability.php, https://adityatekkali.edu.in/aview.php, https://adityatekkali.edu.in/virtuallabs.php

Environmental Sustainability Home Quick Links Environmental Sustainability AITAM Environmental Sustainability Energy Conservation: Solar power generation in campus buildings.
Source: https://adityatekkali.edu.in/environmental_sustainability.php

### previous miss: Database Management Systems faculty

- Turns: ["Database Management Systems faculty"]
- Mode: entity; confidence: 0.8; sources: https://adityatekkali.edu.in/Files/Faculty/IT/profiles/A5INT00T35.pdf, https://adityatekkali.edu.in/csmfaculty.php, https://adityatekkali.edu.in/Files/Faculty/IT/profiles/A5INT00T58.pdf

Faculty whose official profiles list Database Management Systems related interests: 
• **D. R. RAJ** — Assistant Professor — CSM (AI & ML) (A5INT00T35)
• **M. Varalakshmi** — Assistant Professor — CSE (A5INT00T58)
• **JAYAVARDHANARAO SAHUKARU** — Assistant Professor — CSD (Data Science) (A5CSE00T91)
• **Dr. Naresh Tangudu** — Professor & HOD — CSD (Data Science) (A5INT00T31)
• **Ch.Suneetha** — Assistant Professor — CSE (A5CSE00T134)
• **Dr. Eswara Rao Koppala** — Associate Professor — CSE (A5CSE00T15)
Note: listing a subject as an area of interest is not the same as an official course allocation. I could not find an official document assigning who teaches Database Management Systems to a specific branch/batch, so please confirm the timetable/allocation with the department office (AITAM office: 92466 57913 / 94401 21465).

### previous miss: EAPCET cutoff

- Turns: ["EAPCET cutoff"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/examcell/application/Duplicate Marks Memo Application.pdf, https://adityatekkali.edu.in/admissions.php, https://adityatekkali.edu.in/Files/admissions/procedure.pdf

PDF document: Duplicate Marks Memo Application.
Source: https://adityatekkali.edu.in/examcell/application/Duplicate Marks Memo Application.pdf

### previous miss: hall ticket

- Turns: ["hall ticket"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/examcelltimetables.php, https://adityatekkali.edu.in/examcellpreviousquestionpapers.php, https://adityatekkali.edu.in/examcell.php

AITAM - An Autonomous Institution
Source: https://adityatekkali.edu.in/examcelltimetables.php

### previous miss: lateral entry

- Turns: ["lateral entry"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/Files/Circulars/2-1 B.Tech (for LE) Mid-I TT, Nov2022.pdf, https://adityatekkali.edu.in/downloads/examcell/Revised Schedule Mid Exam Oct-14.pdf, https://adityatekkali.edu.in/downloads/examcell/II-I B.Tech _AR13_ I Mid Time Table _Lateral Entry.pdf

ADITYA INSTITUTE OF TECHNOLOGY AND MANAGEMENT (AN AUTONOMOUS INSTITUTION) EXAMINATIONBRANCH IIB.
Source: https://adityatekkali.edu.in/Files/Circulars/2-1 B.Tech (for LE) Mid-I TT, Nov2022.pdf

### previous miss: wifi campus

- Turns: ["wifi campus"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/nssspecialcamp.php, https://adityatekkali.edu.in/environmental_sustainability.php, https://adityatekkali.edu.in/aview.php

NSS Special Camp Home NSS NSS Special Camp NSS Special Camp AITAM National Service Scheme (NSS) 2022-2023 View 2021-2022 View 2017-2018 View 2016-2017 View 2014-2015 View 2013-2014 View NSS ACTIVITIES Committee Members CSR Engagements Press Coverage NSS Special Camp HAR GHAR TIRANGA NSS Regular Acti…
Source: https://adityatekkali.edu.in/nssspecialcamp.php

### previous miss: admission last date

- Turns: ["admission last date"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/admissions.php, https://adityatekkali.edu.in/internationalisation_policy.php, https://adityatekkali.edu.in/admission_statistics.php

Admissions: admission procedure, eligibility, counselling/Category-B details and quick contacts. Admissions Home Admissions AITAM Admission Form Admission Procedure Admission Statistics Internationalisation Policy Admissions CAT-B B.
• Last date to apply for revaluation/recounting is 10th December 2026.
• Admissions AITAM Admission Form Admission Procedure Admission Statistics Internationalisation Policy Admissions CAT-B B.
• in/Files/admissions/procurement_policy_1225.
• pdf) Admission Procedure (https://adityatekkali.
Source: https://adityatekkali.edu.in/admissions.php

### previous miss: cafeteria menu today

- Turns: ["cafeteria menu today"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/isteevents.php, https://adityatekkali.edu.in/iipc.php, https://adityatekkali.edu.in/csievents.php

ISTE EVENTS: latest AITAM notices/circulars with dates and PDF download links. ISTE EVENTS Home Quick Links ISTE ISTE Events 2014-2015 S.
Source: https://adityatekkali.edu.in/isteevents.php

### previous miss: convener quota

- Turns: ["convener quota"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/admissions.php, https://adityatekkali.edu.in/admissions_nri.php, https://adityatekkali.edu.in/internationalisation_policy.php

Admissions: admission procedure, eligibility, counselling/Category-B details and quick contacts. Admissions Home Admissions AITAM Admission Form Admission Procedure Admission Statistics Internationalisation Policy Admissions CAT-B B.
Source: https://adityatekkali.edu.in/admissions.php

### previous miss: EAPCET code enta

- Turns: ["EAPCET code enta"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/examcell/application/Duplicate Marks Memo Application.pdf, https://adityatekkali.edu.in/admissions.php, https://adityatekkali.edu.in/Files/admissions/procedure.pdf

PDF document: Duplicate Marks Memo Application.
Source: https://adityatekkali.edu.in/examcell/application/Duplicate Marks Memo Application.pdf

### previous miss: hostel room rent in nearby lodge

- Turns: ["hostel room rent in nearby lodge"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/hostels.php, https://adityatekkali.edu.in/nssspecialcamp.php, https://adityatekkali.edu.in/grievances.php

Separate boys and girls hostels with mess, internet, water, power and warden facilities. Hostels Home Quick Links Hostels Aitam Hostels Our Institute has on-campus boarding houses for boys and girls separately,…
• Hostels Aitam Hostels Our Institute has on-campus boarding houses for boys and girls separately, provided with all the amenities to ensure utmost comfort and convenience to the inmates.
• For the continuation of education, learning and practice, the hostels are provided with Internet facility round the clock.
• There are two Boys Hostels and two Girls Hostels.
• Each hostel is having a telephone, T.
Source: https://adityatekkali.edu.in/hostels.php

### previous miss: k.srinivasarao

- Turns: ["k.srinivasarao"]
- Mode: clarify; confidence: 0.45; sources: https://adityatekkali.edu.in/faculty/profiles/csm/A5AIML00T10.pdf, https://adityatekkali.edu.in/csmfaculty.php, https://adityatekkali.edu.in/bcafaculty.php

I found 6 faculty matching "k.srinivasarao". Which person did you mean?
• Srinivasa Rao Konni — Assistant Professor, CSE (Artificial Intelligence & Machine Learning) (CSM)
• Mr. Kmidi Srinivasa Rao — Assistant Professor, Computer Applications (BCA)
• Mr. Kakarla Srinivasa Rao — Assistant Professor, Basic Sciences & Humanities (BSH)
• Srinivasa Rao Pathangi — Assistant Professor, Computer Applications (BCA)
• G. Srinivasa Rao — Assistant Professor, Basic Sciences & Humanities (BSH)
• Mr.SrinivasaraoDesetti — Assistant Professor, Electronics & Communication Engineering (ECE)

### previous miss: xyzabcd

- Turns: ["xyzabcd"]
- Mode: no-data; confidence: 0.25; sources: https://adityatekkali.edu.in/contact.php

I could not find a clear answer to this on the AITAM website right now.
• Try asking about admissions, fees, programmes, departments, faculty, hostel, transport, placements, exams or contact details.
• AITAM office: 92466 57913 / 94401 21465
Source: https://adityatekkali.edu.in/contact.php

### previous miss: AR20 regulations

- Turns: ["AR20 regulations"]
- Mode: papers-direct; confidence: 0.85; sources: https://adityatekkali.edu.in/Files/Autonomous/AR-20_Syllabus%20Book_15-05-2023.pdf, https://adityatekkali.edu.in/Files/Autonomous/IT_AR-20Syllabus.pdf, https://adityatekkali.edu.in/Files/Autonomous/AR-20%20Syllabus%20(AIML).pdf

Here are the matching question papers I found:
• AR-20 — AR-20
• AR-20 — AR-20
• AR-20 — AR-20
• AR-22 — AR-22
Use the paper card below to preview the page image(s) and open the original PDF.

### previous miss: How does the library support students preparing for competitive exams?

- Turns: ["How does the library support students preparing for competitive exams?"]
- Mode: extractive; confidence: 0.45; sources: https://adityatekkali.edu.in/libraryrules.php, https://adityatekkali.edu.in/library.php, https://adityatekkali.edu.in/autonomous/Examination%20Rules%20and%20Evaluation%20System.pdf

Library Rules: library resources, timings, rules and digital access. Library Rules Home Quick Links Central Library Library Rules About Library Rules Membership All the students,…
• Central Library Library Rules About Library Rules Membership All the students, teachers and members of the governing body of the college are members of the library.
• The principal, at his discretion, may permit any person to may use of the facilities of the library for short periods.
• The privilege of borrowing books from the library is restricted to the members only.
• Members shall be allowed to borrow books and periodicals (Journals & magazines) as follows: In addition, Faculty can borrow two periodicals for a period of one week and postgraduate student can borrow one periodical for a period of three days.
Source: https://adityatekkali.edu.in/libraryrules.php

### previous miss: mid 1 papers ece

- Turns: ["mid 1 papers ece"]
- Mode: papers-direct; confidence: 0.85; sources: https://sashi299.github.io/aitam-qp-data/papers/qp_3f2fb467ed8c4bec/paper.pdf, https://sashi299.github.io/aitam-qp-data/papers/qp_432877eae75ca6dd/paper.pdf, https://sashi299.github.io/aitam-qp-data/papers/qp_9ccb10e5e87a87dd/paper.pdf

Here are the matching question papers I found:
• Differential Equations (20BST102) — ALL, I-II, AR20, 2026-27, Regular & Supplementary | Pages: 1
• Differential Equations and Vector Calculus (23BHT103) — ALL, I-II, AR23, 2026-27, Regular & Supplementary | Pages: 1
• Differential Equations and Vector Calculus (25BHT103) — ALL, I-II, AR25, 2026-27, Regular & Supplementary | Pages: 1
• CHEMISTRY (25BHT106) — CSC/ECE/EEE, I-II, AR25, 2026-27, Regular & Supplementary | Pages: 1
Use the paper card below to preview the page image(s) and open the original PDF.

### previous miss: NAAC rating

- Turns: ["NAAC rating"]
- Mode: entity; confidence: 0.86; sources: https://adityatekkali.edu.in/about.php, https://adityatekkali.edu.in/naac.php

AITAM accreditation:
• NAAC: accredited with grade **A+** (CGPA 3.30) in 2019.
• AITAM publishes its AICTE mandatory disclosure (approval documents) on the website.
• AITAM is an autonomous institution (see the Autonomous section of the website).
Source: https://adityatekkali.edu.in/about.php

