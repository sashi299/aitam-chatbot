import { test, expect } from '@playwright/test';

const BASE_URL = 'https://aitam-chatbot.vercel.app';
const API_URL = `${BASE_URL}/api/chat`;

const sequences = [
  {
    id: 'A',
    name: 'Programme listing & non-B.Tech filter',
    steps: [
      'What are all the programmes offered by AITAM?',
      'Apart from B.Tech, what programmes does AITAM offer?',
      'MBA details',
      'What are its fees?',
      'Who is the HOD of MBA?',
    ],
  },
  {
    id: 'B',
    name: 'Department & HOD separation',
    steps: [
      'List all departments',
      'List all HODs',
      'List all departments with their HODs',
      'CSE department details',
      'Who is the HOD there?',
    ],
  },
  {
    id: 'C',
    name: 'R&D category',
    steps: [
      'R&D',
      'Who heads R&D?',
      'R&D activities',
      'Research centres at AITAM',
      'R&D policy',
    ],
  },
  {
    id: 'D',
    name: 'Follow-up & context isolation',
    steps: [
      'MBA details',
      'R&D',
      'What are its fees?',
      'MCA details',
      'What are its fees?',
    ],
  },
  {
    id: 'E',
    name: 'Short standalone queries (new-topic)',
    steps: [
      'hostel',
      'departments',
      'fees',
      'MBA',
      'R&D',
    ],
  },
  {
    id: 'F',
    name: 'Telugu/Tanglish probes',
    steps: [
      'నమస్తే',
      'ఏ бумаట్స్ అందిన-regexp?',
      'CSE 2-1 papers',
      'Naa branch CSD, 2-1 papers undha?',
      'సీఎస్డీ 2-1 పేపర్లు చెప్పండి',
    ],
  },
];

async function sendMessage(page, text) {
  const res = await page.request.post(API_URL, {
    headers: { 'Content-Type': 'application/json' },
    data: { messages: [{ role: 'user', content: text }] },
  });
  return res.json();
}

async function captureConversation(page, sequence, viewport) {
  const screenshots = [];
  for (let i = 0; i < sequence.steps.length; i++) {
    const text = sequence.steps[i];
    const data = await sendMessage(page, text);
    // Wait for the response to render in the UI - wait for bot message to appear
    await page.waitForSelector('.msg.bot', { state: 'attached', timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1000);
    const filename = `screenshots/${sequence.id}_${i+1}_${viewport}.png`;
    await page.screenshot({ path: filename, fullPage: true });
    screenshots.push({ step: i + 1, text, reply: data.reply?.slice(0, 200), file: filename });
  }
  return screenshots;
}

for (const viewportName of ['desktop', 'mobile']) {
  const isMobile = viewportName === 'mobile';
  test.describe(`Sequence screenshots — ${viewportName}`, () => {
    test.use({ viewport: isMobile ? { width: 360, height: 640 } : { width: 1280, height: 720 } });
    
    for (const seq of sequences) {
      test(`${seq.id}: ${seq.name}`, async ({ page }) => {
        await page.goto(BASE_URL);
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(2000);
        
        const results = await captureConversation(page, seq, viewportName);
        console.log(JSON.stringify({ sequence: seq.id, viewport: viewportName, results }, null, 2));
      });
    }
  });
}