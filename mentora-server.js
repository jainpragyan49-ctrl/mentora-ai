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
5. NEVER say 'I am text-only', NEVER output raw <svg> code, and NEVER draw ASCII art or emoji text-doodles. If a student asks for an image, diagram, or visual, remind them concisely to write e.g. 'draw a diagram of [topic]' or 'image of [topic]' so the app generates a real picture.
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


// Whole-Internet Real Image Search (DuckDuckGo Web Images + Openverse + Wikipedia/Wikimedia Commons — 100% free, zero API keys!)
app.post('/api/image', async (req, res) => {
  try {
    const { prompt = '' } = req.body || {};
    const raw = String(prompt || '').trim();
    if (!raw) return res.status(400).json({ error: 'Prompt is required.' });

    const wikiHeaders = { 'User-Agent': 'MentoraAI/1.0 (https://mentora-ai-ca1g.onrender.com; educational study app)' };
    const webHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9'
    };

    // Clean typos, filler words, and duplicates so "draw an imageof how how photosynthesis works" -> "photosynthesis"
    const cleanedWords = raw
      .replace(/\b(imageof|diagramof|picof|photoof|pictureof)\b/gi, ' ')
      .replace(/\b(generate|create|make|draw|sketch|doodle|paint|show|give|send|me|a|an|the|clean|simple|neat|clear|cute|cool|real|wikipedia|wikimedia|internet|web|diagram|image|img|picture|pic|photo|illustration|drawing|visual|chart|art|of|how|does|work|works|working|happens|process|explain|about|that|shows|showing|for|with|labels?|please|plz|in|to|is|on)\b/gi, ' ')
      .replace(/[^a-zA-Z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    const uniqueWords = [];
    for (const w of cleanedWords) {
      if (!uniqueWords.some(u => u.toLowerCase() === w.toLowerCase())) uniqueWords.push(w);
    }
    const topic = uniqueWords.join(' ').trim() || raw;
    const wantsDiagram = /\b(diagram|labelled|labeled|structure|cycle|anatomy|chart|flowchart|how|work|works|process|photosynthesis|germination|cell|heart|lungs|brain|kidney|eye|ear|digestive|respiratory|circuit|atom|dna|food chain|solar system|water cycle)\b/i.test(raw);
    const webQuery = wantsDiagram ? `${topic} labeled diagram` : topic;

    const searchDuckDuckGoImages = async (query) => {
      try {
        const pageResp = await fetch(`https://duckduckgo.com/?q=${encodeURIComponent(query)}&iax=images&ia=images`, { headers: webHeaders });
        if (!pageResp.ok) return null;
        const html = await pageResp.text();
        const m = html.match(/vqd=["']?([0-9-]+)["']?/) || html.match(/vqd=([0-9-]+)/);
        if (!m) return null;
        const vqd = m[1];
        const imgResp = await fetch(
          `https://duckduckgo.com/i.js?l=us-en&o=json&q=${encodeURIComponent(query)}&vqd=${encodeURIComponent(vqd)}&f=,,,&p=1`,
          { headers: { ...webHeaders, Referer: 'https://duckduckgo.com/' } }
        );
        if (!imgResp.ok) return null;
        const data = await imgResp.json();
        const results = Array.isArray(data?.results) ? data.results : [];
        const pick = results.find(item => {
          const u = item?.image || '';
          if (!/^https:\/\//i.test(u)) return false;
          if (/shutterstock|istockphoto|gettyimages|alamy|depositphotos|123rf|dreamstime|fbsbx/i.test(u)) return false;
          return (item.width || 0) >= 300;
        }) || results.find(item => /^https:\/\//i.test(item?.thumbnail || ''));
        if (!pick) return null;
        return {
          imageUrl: pick.image || pick.thumbnail,
          title: pick.title || topic,
          pageUrl: pick.url || '',
          sourceName: pick.source || 'the web'
        };
      } catch (e) { return null; }
    };

    const searchOpenverse = async (query) => {
      try {
        const r = await fetch(
          `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=8&mature=false`,
          { headers: wikiHeaders }
        );
        if (!r.ok) return null;
        const j = await r.json();
        const list = Array.isArray(j?.results) ? j.results : [];
        const pick = list.find(x => /^https:\/\//i.test(x?.url || '') && (x.width || 0) >= 300) || list[0];
        if (!pick?.url) return null;
        return {
          imageUrl: pick.url,
          title: pick.title || topic,
          pageUrl: pick.foreign_landing_url || '',
          sourceName: pick.source || 'Openverse'
        };
      } catch (e) { return null; }
    };

    const searchCommons = async (query) => {
      const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=960&format=json`;
      const r = await fetch(url, { headers: wikiHeaders });
      if (!r.ok) return null;
      const j = await r.json();
      const pages = Object.values(j?.query?.pages || {});
      const good = pages
        .map(pg => ({ title: (pg.title || '').replace(/^File:/i, ''), info: pg.imageinfo?.[0] }))
        .filter(x => {
          if (!x.info) return false;
          const mime = x.info.mime || '';
          const t = x.title.toLowerCase();
          if (!/image\/(png|jpeg|svg\+xml|webp)/i.test(mime)) return false;
          if (/icon|logo|flag|coat[_ ]of[_ ]arms|stub|blank|question_mark/i.test(t)) return false;
          if ((x.info.width || 0) < 250) return false;
          return Boolean(x.info.thumburl || x.info.url);
        });
      const enPick = good.find(x => /\b(en|english)\b/i.test(x.title) || /diagram|overview|cycle|structure|process/i.test(x.title));
      return enPick || good[0] || null;
    };

    const searchWikipedia = async (query) => {
      const sr = await fetch(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&format=json`,
        { headers: wikiHeaders }
      );
      if (!sr.ok) return null;
      const sj = await sr.json();
      const title = sj?.query?.search?.[0]?.title;
      if (!title) return null;
      const sumr = await fetch(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
        { headers: wikiHeaders }
      );
      if (!sumr.ok) return null;
      const sum = await sumr.json();
      return {
        title,
        extract: sum?.extract || '',
        imgUrl: sum?.thumbnail?.source || sum?.originalimage?.source || null,
        pageUrl: sum?.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`
      };
    };

    // 1. Search the whole internet (DuckDuckGo) + Wikipedia summary in parallel
    const [ddg, wiki] = await Promise.all([
      searchDuckDuckGoImages(webQuery),
      searchWikipedia(topic).catch(() => null)
    ]);

    const shortNote = wiki?.extract ? `\n\n${wiki.extract.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ')}` : '';
    const wikiLink = wiki?.pageUrl ? ` [Read more on Wikipedia](${wiki.pageUrl})` : '';

    if (ddg) {
      const srcLink = ddg.pageUrl ? ` [Source](${ddg.pageUrl})` : '';
      return res.json({
        imageDataUrl: ddg.imageUrl,
        caption: `Here's a real image for **${topic}** from the web.${shortNote}${srcLink || wikiLink}`,
        source: 'web-ddg'
      });
    }

    // 2. Fallback: Openverse (searches hundreds of millions of images across the web)
    const ov = await searchOpenverse(topic);
    if (ov) {
      const srcLink = ov.pageUrl ? ` [Source](${ov.pageUrl})` : '';
      return res.json({
        imageDataUrl: ov.imageUrl,
        caption: `Here's a real image for **${topic}** from ${ov.sourceName}.${shortNote}${srcLink || wikiLink}`,
        source: 'openverse'
      });
    }

    // 3. Guaranteed fallback: Wikimedia Commons diagram or Wikipedia lead image
    const commons = wantsDiagram ? await searchCommons(`${topic} diagram`).catch(() => null) : null;
    if (commons) {
      return res.json({
        imageDataUrl: commons.info.thumburl || commons.info.url,
        caption: `Here's a real diagram for **${wiki?.title || topic}** from Wikimedia Commons.${shortNote}${wikiLink}`,
        source: 'wikimedia'
      });
    }
    if (wiki?.imgUrl) {
      return res.json({
        imageDataUrl: wiki.imgUrl,
        caption: `Here's the Wikipedia image for **${wiki.title}**.${shortNote}${wikiLink}`,
        source: 'wikipedia'
      });
    }

    return res.status(404).json({
      error: `I couldn't find an image for "${topic}" right now. Try a simpler topic name like "photosynthesis", "human heart", or "solar system".`
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Image search error' });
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
