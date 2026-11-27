# Paste this into Antigravity (agent chat) after opening this folder

You are helping me finish the AITAM college website chatbot in this repo. Read README.md first.

Project: a RAG chatbot. `scraper/scrape.py` crawls the AITAM website into `data/college_data.json`.
`netlify/functions/chat.js` does BM25 retrieval + a Gemini call. `public/widget.js` is the embeddable chat widget.

Do these tasks in order, and tell me what you changed:

1. Run the scraper (`pip install requests beautifulsoup4`, `python scraper/scrape.py`). If the domain or crawl is wrong, fix START_URL. Report page count and total KB.
2. Open `data/college_data.json` and check quality: remove junk pages (login, duplicates, empty menus), and make sure admissions, courses, fees, placements, hostel, departments, faculty and contact details are present. If PDFs hold important info (fee structure, brochure), extract their text too and add it.
3. Create a `.env` from `.env.example` with my Gemini key, then run `npx netlify dev` and test the chat locally.
4. Write `tests/questions.json` with 30 realistic student/parent questions (15 English, 10 Telugu, 5 Tanglish) and a small script that calls the function and prints answers. Find wrong or hallucinated answers and fix them by improving data, chunking, or the system prompt in chat.js.
5. Polish the widget (`public/widget.js`): check on a phone-width viewport, keyboard focus, Telugu text rendering.
6. Prepare deployment: `npx netlify deploy --prod` (set GEMINI_API_KEY in Netlify site environment variables, never commit it).

Rules: do not hardcode API keys. Keep answers grounded in the scraped data only.
