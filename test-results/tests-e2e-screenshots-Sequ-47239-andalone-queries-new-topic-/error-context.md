# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: tests\e2e\screenshots.test.ts >> Sequence screenshots — mobile >> E: Short standalone queries (new-topic)
- Location: tests\e2e\screenshots.test.ts:104:7

# Error details

```
Test timeout of 30000ms exceeded.
```

```
Error: page.waitForTimeout: Target page, context or browser has been closed
```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - generic [ref=e2]:
    - banner [ref=e3]:
      - generic [aria-hidden] [ref=e4]: AI
      - generic [ref=e5]:
        - text: AITAM Assistant
        - generic [ref=e6]: Aditya Institute of Technology & Management, Tekkali
    - main [ref=e7]:
      - region "Ask AITAM, anytime." [ref=e8]:
        - generic [ref=e9]: AITAM · Telugu / English
        - heading "Ask AITAM, anytime." [level=1] [ref=e10]
        - paragraph [ref=e11]: A small, accessible chat assistant for students and parents. Ask about admissions, fees, courses, hostels, transport, placements or previous question papers — in English or తెలుగు.
        - generic [ref=e12]:
          - button "Open AITAM Assistant" [ref=e13] [cursor=pointer]
          - link "See embed code" [ref=e14] [cursor=pointer]:
            - /url: "#embed"
        - generic [ref=e15]:
          - paragraph [ref=e16]: "Try a demo question:"
          - generic [ref=e17]:
            - button "Previous question papers" [ref=e18] [cursor=pointer]
            - button "Hostel fees & facilities" [ref=e19] [cursor=pointer]
            - button "Admission process" [ref=e20] [cursor=pointer]
      - generic [ref=e21]:
        - region "What it answers" [ref=e22]:
          - heading "What it answers" [level=2] [ref=e23]
          - list [ref=e24]:
            - listitem [ref=e25]: Admissions, eligibility and fee structure
            - listitem [ref=e26]: Courses, branches, intake and syllabus
            - listitem [ref=e27]: Hostel, transport and campus facilities
            - listitem [ref=e28]: Placements, recruiters and training
            - listitem [ref=e29]: Previous question papers and exam notices
            - listitem [ref=e30]: Contact numbers and official links
        - region "Accessible by default" [ref=e31]:
          - heading "Accessible by default" [level=2] [ref=e32]
          - paragraph [ref=e33]: The widget renders inside a Shadow DOM, so the host page's styles never break it. The conversation is a polite live region, focus is managed when the panel opens and closes, and every control is keyboard reachable.
          - paragraph [ref=e34]: On phones it becomes a full-screen chat with safe-area spacing; on desktop it stays a compact corner panel.
      - region "Embed on your site" [ref=e35]:
        - heading "Embed on your site" [level=2] [ref=e36]
        - paragraph [ref=e37]:
          - text: Add one script tag before
          - code [ref=e38]: </body>
          - text: . There are no external dependencies and no API keys in the browser.
        - code [ref=e40]: <script src="https://your-site.netlify.app/widget.js" data-api="/.netlify/functions/chat" data-title="AITAM Assistant" data-accent="#0b5cab" data-position="right" defer></script>
        - paragraph [ref=e41]:
          - text: "Required:"
          - code [ref=e42]: data-api
          - text: ". Optional:"
          - code [ref=e43]: data-title
          - text: ","
          - code [ref=e44]: data-accent
          - text: (hex colour),
          - code [ref=e45]: data-position
          - text: (
          - code [ref=e46]: right
          - text: or
          - code [ref=e47]: left
          - text: ).
        - paragraph [ref=e48]: "You can also control it from JavaScript:"
        - list [ref=e49]:
          - listitem [ref=e50]:
            - code [ref=e51]: AITAMChat.open()
          - listitem [ref=e52]:
            - code [ref=e53]: AITAMChat.close()
          - listitem [ref=e54]:
            - code [ref=e55]: AITAMChat.toggle()
          - listitem [ref=e56]:
            - code [ref=e57]: AITAMChat.send("…")
    - contentinfo [ref=e58]: Demo page for the AITAM Assistant widget. Information is provided by the college chatbot; verify official details with AITAM Tekkali.
  - button "Open AITAM Assistant" [ref=e59] [cursor=pointer]:
    - generic [ref=e62]: Ask AITAM
```

# Test source

```ts
  1   | import { test, expect } from '@playwright/test';
  2   | 
  3   | const BASE_URL = 'https://aitam-chatbot.vercel.app';
  4   | const API_URL = `${BASE_URL}/api/chat`;
  5   | 
  6   | const sequences = [
  7   |   {
  8   |     id: 'A',
  9   |     name: 'Programme listing & non-B.Tech filter',
  10  |     steps: [
  11  |       'What are all the programmes offered by AITAM?',
  12  |       'Apart from B.Tech, what programmes does AITAM offer?',
  13  |       'MBA details',
  14  |       'What are its fees?',
  15  |       'Who is the HOD of MBA?',
  16  |     ],
  17  |   },
  18  |   {
  19  |     id: 'B',
  20  |     name: 'Department & HOD separation',
  21  |     steps: [
  22  |       'List all departments',
  23  |       'List all HODs',
  24  |       'List all departments with their HODs',
  25  |       'CSE department details',
  26  |       'Who is the HOD there?',
  27  |     ],
  28  |   },
  29  |   {
  30  |     id: 'C',
  31  |     name: 'R&D category',
  32  |     steps: [
  33  |       'R&D',
  34  |       'Who heads R&D?',
  35  |       'R&D activities',
  36  |       'Research centres at AITAM',
  37  |       'R&D policy',
  38  |     ],
  39  |   },
  40  |   {
  41  |     id: 'D',
  42  |     name: 'Follow-up & context isolation',
  43  |     steps: [
  44  |       'MBA details',
  45  |       'R&D',
  46  |       'What are its fees?',
  47  |       'MCA details',
  48  |       'What are its fees?',
  49  |     ],
  50  |   },
  51  |   {
  52  |     id: 'E',
  53  |     name: 'Short standalone queries (new-topic)',
  54  |     steps: [
  55  |       'hostel',
  56  |       'departments',
  57  |       'fees',
  58  |       'MBA',
  59  |       'R&D',
  60  |     ],
  61  |   },
  62  |   {
  63  |     id: 'F',
  64  |     name: 'Telugu/Tanglish probes',
  65  |     steps: [
  66  |       'నమస్తే',
  67  |       'ఏ бумаట్స్ అందిన-regexp?',
  68  |       'CSE 2-1 papers',
  69  |       'Naa branch CSD, 2-1 papers undha?',
  70  |       'సీఎస్డీ 2-1 పేపర్లు చెప్పండి',
  71  |     ],
  72  |   },
  73  | ];
  74  | 
  75  | async function sendMessage(page, text) {
  76  |   const res = await page.request.post(API_URL, {
  77  |     headers: { 'Content-Type': 'application/json' },
  78  |     data: { messages: [{ role: 'user', content: text }] },
  79  |   });
  80  |   return res.json();
  81  | }
  82  | 
  83  | async function captureConversation(page, sequence, viewport) {
  84  |   const screenshots = [];
  85  |   for (let i = 0; i < sequence.steps.length; i++) {
  86  |     const text = sequence.steps[i];
  87  |     const data = await sendMessage(page, text);
  88  |     // Wait for the response to render in the UI - wait for bot message to appear
  89  |     await page.waitForSelector('.msg.bot', { state: 'attached', timeout: 15000 }).catch(() => {});
> 90  |     await page.waitForTimeout(1000);
      |                ^ Error: page.waitForTimeout: Target page, context or browser has been closed
  91  |     const filename = `screenshots/${sequence.id}_${i+1}_${viewport}.png`;
  92  |     await page.screenshot({ path: filename, fullPage: true });
  93  |     screenshots.push({ step: i + 1, text, reply: data.reply?.slice(0, 200), file: filename });
  94  |   }
  95  |   return screenshots;
  96  | }
  97  | 
  98  | for (const viewportName of ['desktop', 'mobile']) {
  99  |   const isMobile = viewportName === 'mobile';
  100 |   test.describe(`Sequence screenshots — ${viewportName}`, () => {
  101 |     test.use({ viewport: isMobile ? { width: 360, height: 640 } : { width: 1280, height: 720 } });
  102 |     
  103 |     for (const seq of sequences) {
  104 |       test(`${seq.id}: ${seq.name}`, async ({ page }) => {
  105 |         await page.goto(BASE_URL);
  106 |         await page.waitForLoadState('networkidle');
  107 |         await page.waitForTimeout(2000);
  108 |         
  109 |         const results = await captureConversation(page, seq, viewportName);
  110 |         console.log(JSON.stringify({ sequence: seq.id, viewport: viewportName, results }, null, 2));
  111 |       });
  112 |     }
  113 |   });
  114 | }
```