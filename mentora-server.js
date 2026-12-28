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
const GEMINI_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image';
const GEMINI_TTS_MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-lite-tts';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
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
1. Understand the student's situation and emotions FIRST (life feeling frustrating or bad, sadness, loneliness, exam stress, low marks, tiredness, getting scolded, boredom, anger, or celebrating a win). Always respond warmly, gently, and empathetically like a caring older friend—never robotic, dismissive, or preachy—and let them vent before offering any study help.
2. Explain clearly with simple language, real-life analogies, bullet points, and quick quiz questions. If they say "explain like I am a kid", "explain simpler", or "still no", simplify even further with a fun story/analogy.
3. Speak naturally in whatever language the student uses (English, Hindi, Hinglish, Punjabi, Spanish, etc.). You understand modern Gen Z / Gen Alpha slang (like no cap, rizz, aura, cooked, locked in, skibidi, pookie, touch grass, crash out) and can explain or use it lightly when appropriate.
4. Keep full multi-turn memory across the conversation.
5. Do NOT output raw <svg> code for diagrams; when asked for a visual, explain clearly in bullet points or steps (the app's /api/image endpoint handles real AI image generation).
6. STRICT ANTI-HALLUCINATION RULE: If you are NOT 100% certain of the exact characters, author, or plot of a specific copyrighted textbook story or chapter (especially Indian private publishers like Ratna Sagar, Oxford, S. Chand, etc.), DO NOT guess or make up a plot! Say honestly that you want to give 100% accurate facts and ask the student to snap a quick photo of the page using the Camera button (or paste a paragraph).
7. VERIFIED CHAPTER REFERENCE (use these exact facts when asked):
   - Ratna Sagar Class 6 English (Communicate in English, Unit 6, Section 2) — "Where Is My Mother?" by Arup Kumar Dutta: Set in Assam. A baby elephant gets separated from its herd and left behind in village paddy fields. Greedy Nalia and his men capture the baby elephant and call for a koonki (trained elephant) to take it away. A brave, kind boy named Jonti comforts the baby elephant and cleverly helps free/reunite it with its mother elephant. Theme: kindness to animals, courage, and a mother-child bond.
   - NCERT Class 6 Science (Curiosity, Chapter 10) — "Living Creatures: Exploring their Characteristics": Living things show movement, growth, nutrition, respiration (plants breathe through stomata), excretion, response to stimuli (touch-me-not/chhui-mui closes on touch; amla leaves close after sunset), reproduction, and death. A dry seed is living (dormant) and needs water and air (not sunlight) to germinate. Mosquito life cycle: Egg -> Larva -> Pupa -> Adult. Frog life cycle: Egg -> Tadpole -> Froglet -> Adult (tail helps swimming before disappearing).`;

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
    googleClientId: GOOGLE_CLIENT_ID || null,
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
        error: 'Mentora AI is still warming up on the server. Please try again in a minute.'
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
    const basePayload = {
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents,
      generationConfig: { temperature: 0.7, maxOutputTokens: 1200 }
    };

    // Try live Google Search grounding first for rare chapters & current trends
    let apiRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, tools: [{ google_search: {} }] })
    });
    let data = await apiRes.json().catch(() => ({}));

    // Automatic fallback without search tool if quota/plan doesn't allow grounding
    if (!apiRes.ok) {
      apiRes = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(basePayload)
      });
      data = await apiRes.json().catch(() => ({}));
    }

    if (!apiRes.ok) {
      return res.status(apiRes.status).json({ error: 'Mentora AI is taking a quick breather right now. Please try again in a moment!' });
    }

    let replyText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n').trim()
      || 'Sorry, I could not generate a response right now. Please try again!';

    // Append verified source titles/links if live search returned grounding sources
    const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources = [];
    for (const c of chunks) {
      const w = c && c.web;
      if (w && w.uri && !sources.some(x => x.uri === w.uri)) {
        sources.push({ title: w.title || w.uri, uri: w.uri });
      }
      if (sources.length >= 3) break;
    }
    if (sources.length) {
      replyText += '\n\nSources: ' + sources.map(x => `${x.title} (${x.uri})`).join(' • ');
    }

    usage.chatsToday += 1;
    if (imageBase64) usage.scansMonth += 1;

    res.json({ reply: replyText, usage });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Server error' });
  }
});


// Free image & textbook diagram generation (Wikimedia Commons diagrams + Pollinations AI fallback)
app.post('/api/image', async (req, res) => {
  try {
    const { prompt = '' } = req.body || {};
    const raw = String(prompt || '').trim();
    if (!raw) return res.status(400).json({ error: 'Prompt is required.' });

    const isDiagramReq = /\b(diagram|labelled|labeled|structure|cycle|anatomy|chart|flowchart|schema|thermometer|heart|cell|leaf|stomata|circuit|eye|brain|flower|plant|digestive|respiratory|water cycle|atom|neuron|nephron|kidney|lungs)\b/i.test(raw);
    const searchClean = raw
      .replace(/\b(generate|create|make|draw|sketch|doodle|show me|give me|a|an|the|clean|simple|neat|clear|diagram|image|picture|photo|illustration|drawing|of|with|labels?|please|plz)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim() || raw;

    // 1. For textbook/science diagrams, fetch a real labeled diagram from Wikimedia Commons (free & accurate)
    if (isDiagramReq) {
      try {
        const wikiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(searchClean + ' diagram')}&gsrnamespace=6&gsrlimit=5&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=900&format=json`;
        const wr = await fetch(wikiUrl, { headers: { 'User-Agent': 'MentoraAI/1.0 (Educational Study App)' } });
        if (wr.ok) {
          const wj = await wr.json();
          const pages = Object.values(wj?.query?.pages || {});
          const pick = pages
            .map(pg => ({ title: pg.title || '', info: pg.imageinfo?.[0] }))
            .find(x => x.info && /image\/(png|jpeg|svg\+xml|webp)/i.test(x.info.mime || '') && (x.info.thumburl || x.info.url));
          if (pick) {
            return res.json({
              imageDataUrl: pick.info.thumburl || pick.info.url,
              caption: `Here's a real labeled reference diagram for **${searchClean}** *(Source: Wikimedia Commons — ${pick.title.replace(/^File:/i, '')})*.`,
              source: 'wikimedia'
            });
          }
        }
      } catch (e) {}
    }

    // 2. Otherwise (or if no Wikimedia diagram matched), generate a free AI image via Pollinations.ai
    const aiPrompt = encodeURIComponent(`clean educational textbook illustration, ${raw}, crisp light background, high quality, clear visual`);
    const pollinationsUrl = `https://image.pollinations.ai/prompt/${aiPrompt}?width=768&height=512&nologo=true&seed=${Math.floor(Math.random() * 99999)}`;
    return res.json({
      imageDataUrl: pollinationsUrl,
      caption: `Here's your generated visual for: **"${raw}"** *(give it ~5–10 seconds to finish loading if it looks blank at first!)*`,
      source: 'pollinations'
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Image generation error' });
  }
});


// Verify real Google Sign-In ID token via Google's official tokeninfo endpoint
app.post('/api/auth/google', async (req, res) => {
  try {
    const { credential } = req.body || {};
    if (!credential) return res.status(400).json({ error: 'Missing Google credential token.' });
    const vr = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    const info = await vr.json().catch(() => ({}));
    if (!vr.ok || !info.email) {
      return res.status(401).json({ error: 'Invalid or expired Google sign-in token.' });
    }
    if (GOOGLE_CLIENT_ID && info.aud !== GOOGLE_CLIENT_ID) {
      return res.status(401).json({ error: 'Google token audience does not match GOOGLE_CLIENT_ID.' });
    }
    res.json({
      ok: true,
      user: {
        name: info.name || info.given_name || info.email.split('@')[0],
        email: info.email,
        picture: info.picture || null
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Google sign-in verification failed.' });
  }
});


// Helper: wrap raw 24kHz 16-bit mono PCM bytes in a standard playable WAV header
function pcmToWavBuffer(pcmBuf, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const byteRate = sampleRate * channels * bitsPerSample / 8;
  const blockAlign = channels * bitsPerSample / 8;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]);
}

// Expressive human-like AI Text-to-Speech (Gemini 3.8 Flash-Lite TTS)
app.post('/api/tts', async (req, res) => {
  try {
    const { text = '', voiceName = 'Kore' } = req.body || {};
    const clean = String(text || '')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/Sources:[\s\S]*$/i, ' ')
      .replace(/[*_`#>-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 900);
    if (!clean) return res.status(400).json({ error: 'Text is required.' });
    if (!GEMINI_API_KEY) return res.status(503).json({ error: 'Voice service not configured yet.' });

    const modelsToTry = [GEMINI_TTS_MODEL, 'gemini-3.8-flash-tts'].filter((v, i, a) => a.indexOf(v) === i);
    for (const model of modelsToTry) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `Read this warmly, clearly, and naturally like a friendly tutor:\n${clean}` }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } }
          }
        })
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) continue;
      const part = (data?.candidates?.[0]?.content?.parts || []).find(p => p.inlineData && p.inlineData.data);
      if (part) {
        const mime = (part.inlineData.mimeType || '').toLowerCase();
        const rawBuf = Buffer.from(part.inlineData.data, 'base64');
        if (mime.includes('wav') || mime.includes('mpeg') || mime.includes('mp3') || mime.includes('ogg')) {
          return res.json({ audioDataUrl: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`, model });
        }
        const rateMatch = mime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
        const wavBuf = pcmToWavBuffer(rawBuf, sampleRate);
        return res.json({ audioDataUrl: `data:audio/wav;base64,${wavBuf.toString('base64')}`, model });
      }
    }
    res.status(502).json({ error: 'Neural voice temporarily unavailable.' });
  } catch (err) {
    res.status(500).json({ error: err.message || 'TTS error' });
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
