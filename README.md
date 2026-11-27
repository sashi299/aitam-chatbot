# AITAM College Chatbot

RAG chatbot for the AITAM (Aditya Institute of Technology and Management, Tekkali) website (`https://adityatekkali.edu.in`). Answers students and parents in **Telugu** (Telugu script), **English**, or **Tanglish**, strictly grounded in the college's own pages, circulars, and PDFs.

```
scraper/scrape.py             crawls website + PDFs -> data/college_data.json
data/college_data.json        scraped knowledge base (with hashes & lastUpdated dates)
netlify/functions/chat.js     backend: BM25 + live notice fetch + Gemini API (CORS + rate limit)
public/widget.js              embeddable chat widget (mobile/desktop accessible, Telugu fonts)
public/index.html             demo page to test the widget locally
.github/workflows/sync.yml    scheduled 2-hour sync workflow
tests/questions.json          40 evaluation questions (30 core + 10 recent-update)
tests/run_eval.py             evaluation runner against /.netlify/functions/chat
```

## Quick start

```bash
pip install requests beautifulsoup4 pypdf
python scraper/scrape.py              # builds data/college_data.json
cp .env.example .env                  # put your GEMINI_API_KEY inside
npm i -g netlify-cli
npx netlify dev                       # http://localhost:8888
```

Get a free key at https://aistudio.google.com/apikey (note: `GEMINI_MODEL` defaults to `gemini-3.8-flash` with automatic fallback across Flash models).

## How it works

- **Scraper (`scraper/scrape.py`):** Priority-crawls the homepage, exam circulars/results (`exams.adityatekkali.edu.in`), admissions, fees, programs, placements, hostels, transport, departments, faculty, facilities, and contact pages, plus extractable PDFs up to 10 MB via `pypdf` (scanned PDFs without text are logged as `needs OCR` and skipped).
- **Retrieval (`netlify/functions/chat.js`):** Uses overlapping 350-word BM25 chunks with URL-slug boosting and Telugu/Tanglish keyword expansion, plus `thinkingLevel: "minimal"` for fast Flash responses.
- **Security & API hardening:** Includes CORS headers (`ALLOWED_ORIGIN`, default `*`), `OPTIONS` preflight (`204`), sliding-window per-IP rate limiting (`RATE_LIMIT_MAX`, default `25` req/min), and strict body/message validation.
- **Grounding & freshness:** Answers strictly from context, falls back to contacting the college office/admissions with real contact numbers, mentions `"as per notice dated ..."` only when an actual date is present in the data, and ends with `Source: <url>`.

## How live sync works

1. **Scheduled GitHub Action (`.github/workflows/sync.yml`):** Runs every 2 hours (`0 */2 * * *`) and on manual dispatch (`workflow_dispatch`). It runs `python scraper/scrape.py`, which uses SHA-256 content hashes to update only new or changed items and drop `404`/`410` pages. It commits and pushes `data/college_data.json` only when changes exist, triggering an automatic Netlify redeploy.
2. **Real-time live fetch layer (`netlify/functions/chat.js`):** When a user asks about `latest`, `recent`, `today`, `new`, `notice`, `circular`, `exam`, `date`, `result`, or `admission open` (in English, Telugu, or Tanglish), the backend fetches `https://adityatekkali.edu.in/`, `https://exams.adityatekkali.edu.in/circulars.php`, and `https://exams.adityatekkali.edu.in/results.php` live, caches the result in memory for 5 minutes, and injects it as `LIVE (fetched just now)`. If any live fetch fails, it silently falls back to the stored `data/college_data.json`.

## How to update the data

To manually refresh the knowledge base and redeploy:

```bash
python scraper/scrape.py
npx netlify deploy --prod
```

If your site is connected to GitHub on Netlify, pushing an updated `data/college_data.json` (or clicking **Run workflow** on `.github/workflows/sync.yml` in GitHub Actions) automatically triggers a new production deploy.

## Deploy to Netlify

### Option A: CLI deploy

```bash
npx netlify login
npx netlify init
npx netlify env:set GEMINI_API_KEY "YOUR_KEY_HERE"
npx netlify deploy --prod
```

### Option B: Connect GitHub for automatic 2-hour live sync

1. Push this repo to GitHub (make sure `.env` is NOT committed — it is listed in `.gitignore`).
2. In Netlify Dashboard: **Add new site** -> **Import an existing project** -> choose your GitHub repository.
3. Keep build settings from `netlify.toml` (publish directory: `public`, functions directory: `netlify/functions`).
4. Go to **Site configuration > Environment variables** and add `GEMINI_API_KEY` (and optionally `ALLOWED_ORIGIN` set to `https://adityatekkali.edu.in`).
5. Deploy! Every 2 hours `.github/workflows/sync.yml` will update `data/college_data.json` whenever the AITAM site changes and Netlify will auto-redeploy.

## Embed on the real college site

Add this single line right before `</body>` on the AITAM website:

```html
<script src="https://YOUR-SITE.netlify.app/widget.js" data-api="https://YOUR-SITE.netlify.app/.netlify/functions/chat" defer></script>
```
