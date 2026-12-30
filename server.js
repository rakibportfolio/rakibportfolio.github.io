const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '8874694866:AAEmdXxd3DP3B8J4L2sHS0pIxVR98HV9vqI';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '8279465535';

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sendTelegramMessage(text, replyMarkup = null) {
  return new Promise((resolve, reject) => {
    const payload = {
      chat_id: TELEGRAM_CHAT_ID,
      text: text,
      parse_mode: 'HTML',
      disable_web_page_preview: false
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const postData = JSON.stringify(payload);

    const options = {
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      },
      timeout: 10000
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(parsed);
        } catch (e) {
          resolve({ ok: res.statusCode === 200, raw: data });
        }
      });
    });

    req.on('error', (err) => {
      console.error('Telegram request error:', err);
      reject(err);
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Telegram request timed out'));
    });

    req.write(postData);
    req.end();
  });
}

async function sendTelegramVideo(filePath, caption, replyMarkup = null) {
  const fileBuf = fs.readFileSync(filePath);
  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption);
  form.append('parse_mode', 'HTML');
  form.append('supports_streaming', 'true');
  if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup));
  form.append('video', new Blob([fileBuf], { type: 'video/mp4' }), path.basename(filePath));

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendVideo`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(15000)
  });
  const parsed = await res.json();
  if (!parsed.ok) throw new Error(parsed.description || 'Telegram sendVideo failed');
  return parsed;
}

function sanitizeVideoUrl(raw) {
  const val = (raw || '').trim();
  if (!val) return '';
  if (/^https?:\/\/(drive\.google\.com|youtu\.be|www\.youtube\.com|www\.facebook\.com|zenticmedia\.com|www\.zenticmedia\.com|localhost(?::\d+)?)\//i.test(val)) {
    return val;
  }
  return '';
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function detectNicheFromText(text, fallbackNiche) {
  const s = String(text || '').toLowerCase();
  if (/(real\s*estate|property|villa|land|aerial|drone|dubai|plot|apartment|resort)/.test(s)) {
    return { niche: 'realestate', label: 'Real Estate' };
  }
  if (/(bangla|bengali|dhaka|sylhet|eid|bd)/.test(s)) {
    return { niche: 'bangla', label: 'Bangla Promo' };
  }
  if (/(e-?com|product|apparel|fashion|clothing|store|shop|ugc|unboxing|brand\s*promo)/.test(s)) {
    return { niche: 'ecommerce', label: 'E-Commerce' };
  }
  if (/(saas|software|app|ad|commercial|agency|corporate|client|tech|finance|car\s*wash|visa)/.test(s)) {
    return { niche: 'commercial', label: 'Commercial' };
  }
  if (fallbackNiche === 'realestate') return { niche: 'realestate', label: 'Real Estate' };
  if (fallbackNiche === 'bangla') return { niche: 'bangla', label: 'Bangla Promo' };
  if (fallbackNiche === 'ecommerce') return { niche: 'ecommerce', label: 'E-Commerce' };
  return { niche: 'commercial', label: 'Commercial' };
}

function buildSyncedVideoMeta(rawTitle, vertical, subfolderName = '') {
  let clean = String(rawTitle || '').trim();
  clean = clean.replace(/\.(mp4|mov|mkv|webm|m4v|avi)$/i, '').trim();

  let bracketText = '';
  const tagMatch = clean.match(/^\[([^\]]+)\]\s*(.+)$/);
  if (tagMatch) {
    bracketText = tagMatch[1].trim();
    clean = tagMatch[2].trim();
  }

  const detected = detectNicheFromText(
    `${bracketText} ${subfolderName} ${clean}`,
    vertical ? 'commercial' : 'commercial'
  );
  if (!clean.includes(' ') && /[-_]/.test(clean)) {
    clean = clean.replace(/^\d+[-_]\d{8,}[-_]?/, '').replace(/[-_]+/g, ' ');
  } else {
    clean = clean.replace(/[_]+/g, ' ');
  }
  const title = clean.replace(/\s{2,}/g, ' ').trim() || 'Client Edit';
  return {
    title,
    niche: detected.niche,
    tag: `${detected.label} · ${vertical ? '9:16' : '16:9'}`
  };
}

const driveThumbUrlMap = new Map();
const driveThumbCache = new Map();

function parseEmbeddedDriveFolder(html) {
  const files = [];
  const subfolders = [];
  const chunks = String(html || '').split('<div class="flip-entry" ');
  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i];
    const idMatch = chunk.match(/^id="entry-([A-Za-z0-9_-]{10,})"/);
    const titleMatch = chunk.match(/<div class="flip-entry-title">([\s\S]*?)<\/div>/);
    const linkMatch = chunk.match(/href="https:\/\/drive\.google\.com\/(drive\/folders|file\/d)\/([A-Za-z0-9_-]{10,})/);
    if (!idMatch || !titleMatch || !linkMatch) continue;

    const entryId = idMatch[1];
    const rawTitle = decodeHtmlEntities(titleMatch[1]).trim();
    const kind = linkMatch[1];

    if (kind === 'drive/folders') {
      subfolders.push({ id: entryId, name: rawTitle });
      continue;
    }

    const isVideo =
      /\/type\/video\//i.test(chunk) ||
      /alt="Video"/i.test(chunk) ||
      /\.(mp4|mov|mkv|webm|m4v|avi)$/i.test(rawTitle);
    if (!isVideo) continue;

    const thumbMatch = chunk.match(/<div class="flip-entry-thumb">[\s\S]*?<img[^>]+src="([^"]+)"/);
    let upstreamThumb = thumbMatch ? decodeHtmlEntities(thumbMatch[1]) : '';
    if (upstreamThumb && upstreamThumb.includes('googleusercontent.com')) {
      upstreamThumb = upstreamThumb.replace(/=s\d+(-[a-z]+)?$/i, '=s900');
      driveThumbUrlMap.set(entryId, upstreamThumb);
    }

    files.push({
      drive: entryId,
      rawTitle,
      thumb: `/api/drive-thumb/${entryId}`,
      fallback: `https://drive.google.com/thumbnail?id=${entryId}&sz=w900`
    });
  }
  return { files, subfolders };
}

async function fetchDriveThumbnail(fileId) {
  const cached = driveThumbCache.get(fileId);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const candidates = [];
  const mapped = driveThumbUrlMap.get(fileId);
  if (mapped) candidates.push(mapped);
  candidates.push(`https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w900`);
  candidates.push(`https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}=w900`);

  for (const url of candidates) {
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'ZenticStudioSync/1.0' },
        signal: AbortSignal.timeout(8000)
      });
      const ct = resp.headers.get('content-type') || '';
      if (resp.ok && ct.startsWith('image/')) {
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length > 200) {
          if (driveThumbCache.size >= 120) {
            const firstKey = driveThumbCache.keys().next().value;
            if (firstKey) driveThumbCache.delete(firstKey);
          }
          const entry = { buf, contentType: ct, expiresAt: Date.now() + 3600 * 1000 };
          driveThumbCache.set(fileId, entry);
          return entry;
        }
      }
    } catch {}
  }
  return null;
}

async function fetchDriveFolderVideos(folderId, vertical, depth = 0, subfolderName = '') {
  if (!folderId) return [];
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'ZenticStudioSync/1.0' },
    signal: AbortSignal.timeout(8000)
  });
  if (!resp.ok) throw new Error(`Drive folder ${folderId} returned HTTP ${resp.status}`);
  const html = await resp.text();
  const { files, subfolders } = parseEmbeddedDriveFolder(html);

  const items = files.map((f) => {
    const meta = buildSyncedVideoMeta(f.rawTitle, vertical, subfolderName);
    return {
      drive: f.drive,
      title: meta.title,
      tag: meta.tag,
      niche: meta.niche,
      thumb: f.thumb,
      fallback: f.fallback,
      synced: true
    };
  });

  if (depth === 0 && subfolders.length) {
    const subResults = await Promise.allSettled(
      subfolders.slice(0, 8).map((sf) => fetchDriveFolderVideos(sf.id, vertical, 1, sf.name))
    );
    for (const res of subResults) {
      if (res.status === 'fulfilled' && Array.isArray(res.value)) {
        items.push(...res.value);
      }
    }
  }
  return items;
}

function getDriveSyncConfig() {
  let cfg = {};
  try {
    const cfgPath = path.join(__dirname, 'data', 'drive-sync.json');
    if (fs.existsSync(cfgPath)) cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (e) {}
  return {
    longFolderId: (process.env.DRIVE_LONG_FOLDER || cfg.longFolderId || '').trim(),
    shortFolderId: (process.env.DRIVE_SHORT_FOLDER || cfg.shortFolderId || '').trim(),
    cacheSeconds: Number(cfg.cacheSeconds) > 0 ? Number(cfg.cacheSeconds) : 60
  };
}

let driveSyncCache = { data: null, expiresAt: 0 };

async function syncDrivePortfolio(forceRefresh = false) {
  const now = Date.now();
  const cfg = getDriveSyncConfig();
  if (!forceRefresh && driveSyncCache.data && now < driveSyncCache.expiresAt) {
    return { ...driveSyncCache.data, cached: true };
  }

  const dedupe = (arr) => {
    const seen = new Set();
    return arr.filter((v) => {
      if (!v || !v.drive || seen.has(v.drive)) return false;
      seen.add(v.drive);
      return true;
    });
  };

  try {
    const [longRes, shortRes] = await Promise.allSettled([
      fetchDriveFolderVideos(cfg.longFolderId, false),
      fetchDriveFolderVideos(cfg.shortFolderId, true)
    ]);

    const prev = driveSyncCache.data || { longForm: [], shorts: [] };
    const longForm = longRes.status === 'fulfilled' ? dedupe(longRes.value) : prev.longForm;
    const shorts = shortRes.status === 'fulfilled' ? dedupe(shortRes.value) : prev.shorts;
    const warning = [
      longRes.status === 'rejected' ? longRes.reason?.message : '',
      shortRes.status === 'rejected' ? shortRes.reason?.message : ''
    ].filter(Boolean).join('; ');

    const payload = {
      ok: true,
      longForm,
      shorts,
      syncedAt: new Date().toISOString(),
      folders: {
        long: cfg.longFolderId,
        short: cfg.shortFolderId
      },
      ...(warning ? { warning } : {})
    };
    driveSyncCache = { data: payload, expiresAt: now + cfg.cacheSeconds * 1000 };
    return { ...payload, cached: false };
  } catch (err) {
    if (driveSyncCache.data) return { ...driveSyncCache.data, cached: true, warning: err.message };
    return { ok: true, longForm: [], shorts: [], syncedAt: new Date().toISOString(), cached: false, warning: err.message };
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.ico': 'image/x-icon'
};

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1e6) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        const qs = require('querystring');
        resolve(qs.parse(body));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer((req, res) => {
  const [rawPath, rawQuery] = req.url.split('?');
  const queryStr = rawQuery ? `?${rawQuery}` : '';

  // Handle CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400'
    });
    res.end();
    return;
  }

  // Same-Origin Google Drive Thumbnail Proxy (avoids IP-signed lh3 403s & cross-origin browser blocks)
  if (req.method === 'GET' && rawPath.startsWith('/api/drive-thumb/')) {
    const fileId = rawPath.slice('/api/drive-thumb/'.length).replace(/\/+$/, '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(fileId)) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Invalid file ID');
      return;
    }
    fetchDriveThumbnail(fileId)
      .then((thumb) => {
        if (!thumb) {
          res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
          res.end('Thumbnail unavailable');
          return;
        }
        res.writeHead(200, {
          'Content-Type': thumb.contentType,
          'Content-Length': thumb.buf.length,
          'Cache-Control': 'public, max-age=3600',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(thumb.buf);
      })
      .catch(() => {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('Upstream thumbnail error');
      });
    return;
  }

  // Auto-Synced Google Drive Portfolio Feed (60s server cache + ?refresh=1 force sync)
  if (req.method === 'GET' && (rawPath === '/api/drive-portfolio' || rawPath === '/api/drive-portfolio/')) {
    const force = /(?:^|&)refresh=1(?:&|$)/.test(rawQuery || '');
    syncDrivePortfolio(force)
      .then((payload) => {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache, no-store, must-revalidate'
        });
        res.end(JSON.stringify(payload));
      })
      .catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      });
    return;
  }

  // Handle Client Project Brief to Telegram Bot
  if (req.method === 'POST' && (rawPath === '/api/contact' || rawPath === '/api/contact/')) {
    readRequestBody(req)
      .then(async (data) => {
        const name = (data.name || '').trim();
        const contact = (data.contact || '').trim();
        if (!name || !contact) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ ok: false, error: 'Name and contact are required.' }));
          return;
        }
        const mode = (data.mode || 'quick').trim();
        const service = (data.service || 'Video Editing').trim();
        const estimate = (data.estimate || '').trim();
        const styleRef = (data.styleRef || '').trim();
        const styleUrl = sanitizeVideoUrl(data.styleUrl);
        const safeDriveId = /^[A-Za-z0-9_-]{15,}$/.test((data.styleDriveId || '').trim())
          ? data.styleDriveId.trim()
          : '';
        const notes = (data.notes || '').trim();
        const nowStr = new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' });

        const tgMessage =
          `🎬 <b>NEW ZENTIC PROJECT LEAD</b>\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `⚡ <b>Mode:</b> ${mode === 'detailed' ? 'Full Brief &amp; Calculator' : 'Quick Style Request ("Want edit like this")'}\n` +
          `👤 <b>Name:</b> ${escapeHtml(name)}\n` +
          `📞 <b>Contact:</b> ${escapeHtml(contact)}\n` +
          (styleRef ? `🎯 <b>Reference Style:</b> ${escapeHtml(styleRef)}\n` : '') +
          (styleUrl ? `🔗 <b>Watch Video:</b> ${escapeHtml(styleUrl)}\n` : '') +
          `🎞️ <b>Service:</b> ${escapeHtml(service)}\n` +
          (estimate ? `💵 <b>Estimate:</b> ${escapeHtml(estimate)}\n` : '') +
          (notes ? `\n📝 <b>Project Details:</b>\n${escapeHtml(notes)}\n` : '') +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `🕒 <i>Received: ${nowStr} (BST)</i>`;

        const replyMarkup = /^https:\/\//i.test(styleUrl)
          ? { inline_keyboard: [[{ text: '🎬 Watch Reference Video', url: styleUrl }]] }
          : null;

        try {
          const previewPath = safeDriveId
            ? path.join(__dirname, 'assets', 'previews', `${safeDriveId}.mp4`)
            : '';
          let sentAsVideo = false;
          if (previewPath && fs.existsSync(previewPath) && tgMessage.length <= 980) {
            try {
              await sendTelegramVideo(previewPath, tgMessage, replyMarkup);
              sentAsVideo = true;
            } catch (vidErr) {
              console.error('Telegram sendVideo fallback to text:', vidErr);
            }
          }
          if (!sentAsVideo) {
            await sendTelegramMessage(tgMessage, replyMarkup);
          }
        } catch (tgErr) {
          console.error('Failed to dispatch contact telegram lead:', tgErr);
        }

        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true, message: 'Lead received and sent to Zentic studio team.' }));
      })
      .catch((err) => {
        console.error('Error handling /api/contact:', err);
        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: false, error: 'Server error processing brief.' }));
      });
    return;
  }

  // Handle Application Submission to Telegram Bot
  if (req.method === 'POST' && (rawPath === '/api/apply' || rawPath === '/api/apply/')) {
    readRequestBody(req)
      .then(async (data) => {
        const name = data.name || 'Anonymous';
        const wa = data.wa || data.whatsapp || 'N/A';
        const em = data.em || data.email || 'N/A';
        const loc = data.loc || data.location || 'N/A';
        const ex = data.ex || data.experience || 'Not specified';
        const specPrimary = data.spec_primary || (Array.isArray(data.skills) ? data.skills.join(', ') : (data.skills || 'Not specified'));
        const specSecondary = data.spec_secondary || 'None';
        const contentStyle = data.content_style || (Array.isArray(data.content_types) ? data.content_types.join(', ') : (data.content_types || 'Not specified'));
        const hardware = data.hardware || 'Not specified';
        const capacity = data.capacity || 'Not specified';
        const portfolio = data.portfolio || data.portfolio_url || 'N/A';
        const about = data.about || data.notes || 'N/A';

        const nowStr = new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' });

        const tgMessage = 
          `🎬 <b>NEW VIDEO EDITOR APPLICATION</b>\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>Name:</b> ${escapeHtml(name)}\n` +
          `📱 <b>WhatsApp:</b> ${escapeHtml(wa)}\n` +
          `✉️ <b>Email:</b> ${escapeHtml(em)}\n` +
          `📍 <b>Location:</b> ${escapeHtml(loc)}\n\n` +
          `💻 <b>Software:</b> Premiere Pro &amp; After Effects\n` +
          `⏳ <b>Experience:</b> ${escapeHtml(ex)}\n` +
          `⚡ <b>Primary Skill:</b> ${escapeHtml(specPrimary)}\n` +
          `🎯 <b>Secondary Focus:</b> ${escapeHtml(specSecondary)}\n` +
          `📱 <b>Content Format:</b> ${escapeHtml(contentStyle)}\n` +
          `🖥️ <b>Editing Rig:</b> ${escapeHtml(hardware)}\n` +
          `⏱️ <b>Turnaround:</b> ${escapeHtml(capacity)}\n\n` +
          `🔗 <b>Portfolio / Showreel:</b>\n${escapeHtml(portfolio)}\n\n` +
          `📝 <b>Workflow Notes:</b>\n${escapeHtml(about)}\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `✅ <i>Agreed to Studio Ground Rules (No Advance, 100% Deadlines)</i>\n` +
          `🕒 <i>Submitted: ${nowStr} (BST)</i>`;

        try {
          await sendTelegramMessage(tgMessage);
        } catch (tgErr) {
          console.error('Failed to dispatch telegram notification:', tgErr);
        }

        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ ok: true, message: 'Application received and forwarded to Telegram.' }));
      })
      .catch((err) => {
        console.error('Error handling /api/apply:', err);
        res.writeHead(500, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ ok: false, error: 'Server error processing application' }));
      });
    return;
  }

  // 1. Redirect /index.html to clean root domain /
  if (rawPath === '/index.html') {
    res.writeHead(301, { 'Location': '/' + queryStr });
    res.end();
    return;
  }

  // Redirect legacy section paths while preserving dedicated /portfolio and /contact pages
  const sectionRedirects = {
    '/services': '/#services',
    '/case-studies': '/#process',
    '/about': '/#about',
    '/our-team': '/#about'
  };
  const cleanLookup = rawPath.replace(/\/+$/, '').replace(/\.html$/, '');
  if (sectionRedirects[cleanLookup]) {
    res.writeHead(302, { 'Location': sectionRedirects[cleanLookup] });
    res.end();
    return;
  }

  // 2. Redirect .html extension to clean path (e.g. /services.html -> /services)
  // IMPORTANT: Do NOT redirect Google site verification files
  if (rawPath.endsWith('.html') && !rawPath.startsWith('/google')) {
    const cleanPath = rawPath.replace(/\.html$/, '');
    res.writeHead(301, { 'Location': cleanPath + queryStr });
    res.end();
    return;
  }

  // 3. Resolve file path
  let reqUrl = rawPath === '/' ? '/index.html' : rawPath;
  try {
    reqUrl = decodeURIComponent(reqUrl);
  } catch (e) {}

  let filePath = path.join(__dirname, reqUrl);

  // If path is a clean directory or clean route, find corresponding html file
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    if (fs.existsSync(filePath + '.html') && fs.statSync(filePath + '.html').isFile()) {
      filePath = filePath + '.html';
    } else if (fs.existsSync(path.join(filePath, 'index.html')) && fs.statSync(path.join(filePath, 'index.html')).isFile()) {
      filePath = path.join(filePath, 'index.html');
    }
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const range = req.headers.range;

    if (range && stats.size) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stats.size - 1;
      const chunksize = (end - start) + 1;
      const file = fs.createReadStream(filePath, { start, end });
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stats.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      });
      file.pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Length': stats.size,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
