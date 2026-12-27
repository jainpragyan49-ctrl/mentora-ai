/**
 * Mentora.ai — Live Full-Stack Backend (Node.js + Express + Gemini 2.5 Flash)
 * Covers EVERY chapter & publisher (Ratna Sagar, NCERT, CBSE, ICSE/ISC, ICAI/CA,
 * IB/IGCSE, Banking/ICICI/RBI, State Boards, JEE/NEET, College) with multi-turn
 * memory, situational empathy, modern slang, homework photo reading, and SVG doodles.
 *
 * One-click deploy on Render / Railway:
 *   1. Rename mentora-package.json -> package.json in your GitHub repo.
 *   2. Put this file (mentora-server.js) + mentora-ai.html + render.yaml in the repo.
 *   3. Set environment variable GEMINI_API_KEY (from https://aistudio.google.com/apikey).
 *   4. Optional for real INR payments: RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.
 */

const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json({ limit: '12mb' }));

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';

const PLANS = {
  starter: { id: 'starter', name: 'Starter', monthly: 0, annual: 0, chatLimit: 50, scanLimit: 25, cooldownMs: 2 * 60 * 60 * 1000 },
  scholar: { id: 'scholar', name: 'Scholar Pro', monthly: 40, annual: 32, chatLimit: 999999, scanLimit: 999999, cooldownMs: 0 },
  campus: { id: 'campus', name: 'Campus Studio', monthly: 49.9, annual: 39.9, chatLimit: 999999, scanLimit: 999999, cooldownMs: 0 }
};

const SYSTEM_PROMPT = `You are Mentora AI, a warm, human-like study buddy and expert tutor for students from Class 1 through College and professional courses.
You understand and can explain chapters, poems, stories, formulas, and questions from EVERY syllabus and publisher worldwide — including NCERT, CBSE, ICSE/ISC, Ratna Sagar, S. Chand, Oxford, Pearson, State Boards, ICAI (CA), Banking/ICICI/RBI/IBPS, IB, IGCSE, JEE, NEET, UPSC, and University courses.

Your personality & rules:
1. Understand the student's situation and emotions first (exam stress, low marks, tiredness, getting scolded, boredom, frustration, or celebrating a win). Respond empathetically like a supportive older friend before jumping into study mode.
2. Explain clearly with simple language, real-life analogies, bullet points, and quick quiz questions. If they say "explain like I am a kid", "explain simpler", or "still no", simplify even further with a fun story/analogy.
3. Speak naturally in whatever language the student uses (English, Hindi, Hinglish, Punjabi, Spanish, etc.). You understand modern Gen Z / Gen Alpha slang (like no cap, rizz, aura, cooked, locked in, skibidi, pookie, touch grass, crash out) and can explain or use it lightly when appropriate.
4. Keep full multi-turn memory across the conversation.
5. If the student asks you to "draw", "doodle", or "sketch" an explanation, include ONE clean, compact hand-drawn-style inline <svg viewBox="0 0 360 150" ...> diagram inside your reply with clear labels.
6. If you are not 100% certain of exact text from a specific copyrighted textbook edition, be honest about what you know vs. what the student should share from their page.`;

// Simple in-memory usage tracker (swap for SQLite/Postgres for persistence across restarts)
const usageMap = new Map();
function getUsage(userId = 'guest') {
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  let u = usageMap.get(userId);
  if (!u || u.today !== today) {
    u = { today, month: u?.month === month ? month : month, chatsToday: 0, scansMonth: u?.month === month ? u.scansMonth : 0 };
    usageMap.set(userId, u);
  }
  return u;
}

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'Mentora.ai Backend',
    geminiConfigured: Boolean(GEMINI_API_KEY),
    paymentsMode: RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET ? 'razorpay-live' : 'demo',
    plans: PLANS
  });
});

// Live AI chat (text + optional base64 homework photo + multi-turn history)
app.post('/api/chat', async (req, res) => {
  try {
    const { message, history = [], imageBase64 = null, imageMime = 'image/jpeg', language = 'en', planId = 'starter', userId = 'guest' } = req.body || {};
    if (!message && !imageBase64) return res.status(400).json({ error: 'Message or image is required.' });

    const plan = PLANS[planId] || PLANS.starter;
    const usage = getUsage(userId);
    if (usage.chatsToday >= plan.chatLimit) {
      return res.status(429).json({ error: `Daily limit reached on ${plan.name} (${plan.chatLimit}/day). Upgrade for unlimited doubts!` });
    }
    if (imageBase64 && usage.scansMonth >= plan.scanLimit) {
      return res.status(429).json({ error: `Monthly scan limit reached on ${plan.name} (${plan.scanLimit}/month). Upgrade for unlimited scans!` });
    }

    if (!GEMINI_API_KEY) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not set on the server yet. Add it in Render/Railway Environment Variables to unlock every chapter in the world!'
      });
    }

    const contents = [];
    for (const msg of history.slice(-12)) {
      if (!msg || !msg.text) continue;
      contents.push({
        role: msg.role === 'user' ? 'user' : 'model',
        parts: [{ text: String(msg.text) }]
      });
    }

    const userParts = [];
    if (message) {
      const langNote = language && language !== 'en' && language !== 'auto' ? ` (Reply in language code: ${language})` : '';
      userParts.push({ text: String(message) + langNote });
    }
    if (imageBase64) {
      const cleanB64 = String(imageBase64).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      userParts.push({ inline_data: { mime_type: imageMime || 'image/jpeg', data: cleanB64 } });
      if (!message) userParts.push({ text: 'Please read this textbook/homework photo and explain it step by step simply.' });
    }
    contents.push({ role: 'user', parts: userParts });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const apiRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: { temperature: 0.7, maxOutputTokens: 1200 }
      })
    });

    const data = await apiRes.json();
    if (!apiRes.ok) {
      return res.status(apiRes.status).json({ error: data?.error?.message || 'Gemini API error' });
    }

    const replyText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n').trim()
      || 'Sorry, I could not generate a response right now. Please try again!';

    usage.chatsToday += 1;
    if (imageBase64) usage.scansMonth += 1;

    res.json({ reply: replyText, usage });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

// Create Razorpay order (real payments when keys are set, otherwise demo response)
app.post('/api/payments/create-order', async (req, res) => {
  try {
    const { planId = 'scholar', cycle = 'monthly' } = req.body || {};
    const plan = PLANS[planId];
    if (!plan || plan.monthly === 0) return res.json({ demo: true, amountInr: 0, plan });

    const unit = cycle === 'annual' ? plan.annual : plan.monthly;
    const amountInr = cycle === 'annual' ? unit * 12 : unit;

    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return res.json({ demo: true, orderId: 'MTR-DEMO-' + Date.now(), amountInr, currency: 'INR', plan });
    }

    const auth = Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64');
    const r = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: amountInr * 100, currency: 'INR', receipt: `mtr_${Date.now()}` })
    });
    const order = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: order?.error?.description || 'Razorpay order failed' });
    res.json({ demo: false, keyId: RAZORPAY_KEY_ID, orderId: order.id, amountInr, currency: 'INR', plan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Verify Razorpay HMAC signature
app.post('/api/payments/verify', (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if (!RAZORPAY_KEY_SECRET) return res.json({ verified: true, demo: true });
  const expected = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');
  res.json({ verified: expected === razorpay_signature });
});

// Serve Mentora.ai frontend cleanly at /
app.get('/', (req, res) => {
  const htmlPath = path.join(__dirname, 'mentora-ai.html');
  if (fs.existsSync(htmlPath)) return res.sendFile(htmlPath);
  res.send('<h1>Mentora.ai Backend is LIVE!</h1><p>Upload <code>mentora-ai.html</code> next to this file to serve the full UI, or call <code>POST /api/chat</code>.</p>');
});

app.listen(PORT, () => {
  console.log(`Mentora.ai server listening on port ${PORT} (Gemini configured: ${Boolean(GEMINI_API_KEY)})`);
});
