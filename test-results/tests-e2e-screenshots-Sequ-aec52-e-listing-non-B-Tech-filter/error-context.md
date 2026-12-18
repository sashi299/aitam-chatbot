# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: tests\e2e\screenshots.test.ts >> Sequence screenshots — desktop >> A: Programme listing & non-B.Tech filter
- Location: tests\e2e\screenshots.test.ts:104:7

# Error details

```
Test timeout of 30000ms exceeded.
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