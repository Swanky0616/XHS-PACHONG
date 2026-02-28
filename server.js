const express = require('express');
const fs = require('fs/promises');
const fssync = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const app = express();
const PORT = Number(process.env.PORT) || 3050;
const ROOT = __dirname;
const HISTORY_ROOT = path.join(ROOT, 'outputs', 'history');
const AUTH_ROOT = path.join(ROOT, 'outputs', 'auth');
const AUTH_STATE_FILE = path.join(AUTH_ROOT, 'xhs-storage-state.json');

const MIN_LIKES = 100;
const PRIORITY_TERMS = ['ai', '音乐', 'ai音乐', '英语', '钢琴', '吉他'];
const PRIORITY_RATIO = 0.7;

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(ROOT, 'public')));

const STOP_WORDS = new Set([
  '的', '了', '和', '是', '就', '都', '而', '及', '与', '着', '或', '一个', '我们', '你们', '他们',
  '你', '我', '他', '她', '它', '这', '那', '这个', '那个', '可以', '怎么', '什么', '真的', '今天',
  '昨天', '最近', '一定', '就是', '一下', '一下子', '进行', '已经', '还是', '因为', '所以', '如果',
  '以及', '然后', '还有', '并且', '但是', '不是', '没有', '自己', '大家', '时候', '一个月',
  '我的', '你的', '他的', '她的', '它的', '一些', '一种', '这次', '感觉', '问题', '内容', '分享'
]);

function normalizeNumber(value) {
  if (value === null || value === undefined) return 0;
  const raw = String(value).trim();
  if (!raw) return 0;

  const cleaned = raw.replace(/,/g, '').replace(/\+/g, '').trim();
  if (/^\d+(\.\d+)?w$/i.test(cleaned)) return Math.round(parseFloat(cleaned) * 10000);
  if (/^\d+(\.\d+)?万$/i.test(cleaned)) return Math.round(parseFloat(cleaned) * 10000);
  if (/^\d+(\.\d+)?k$/i.test(cleaned)) return Math.round(parseFloat(cleaned) * 1000);

  const num = Number(cleaned.replace(/[^\d.]/g, ''));
  return Number.isFinite(num) ? Math.round(num) : 0;
}

function parseTimestamp(input) {
  if (!input) return null;

  if (typeof input === 'number') {
    if (input > 10_000_000_000) return input;
    if (input > 1_000_000_000) return input * 1000;
    return null;
  }

  const n = Number(input);
  if (Number.isFinite(n) && n > 0) return parseTimestamp(n);

  const t = Date.parse(String(input));
  return Number.isFinite(t) ? t : null;
}

function toISO(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function normalizePhrase(s) {
  return String(s || '').trim().toLowerCase().replace(/[\s]+/g, '');
}

function extractLeadPhrases(title) {
  const raw = String(title || '').trim();
  if (!raw) return [];

  const head = raw.split(/[，。！？!?、；;\n]/)[0].trim();
  if (!head) return [];

  const compact = normalizePhrase(head).replace(/[^\u4e00-\u9fff0-9a-z]/gi, '');
  if (compact.length < 2) return [];

  const out = [];
  for (let n = 2; n <= 6; n += 1) {
    if (compact.length >= n) out.push(compact.slice(0, n));
  }
  return out;
}

function segmentTitle(title) {
  const text = String(title || '').trim().toLowerCase();
  if (!text) return [];

  const cleaned = text.replace(/[\p{P}\p{S}\s]+/gu, ' ').trim();
  if (!cleaned) return [];

  const hasChinese = /[\u4e00-\u9fff]/.test(cleaned);
  if (!hasChinese) {
    return cleaned
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => /^[a-z0-9]+$/i.test(w))
      .filter((w) => w.length >= 2 && w.length <= 24 && !STOP_WORDS.has(w));
  }

  const seg = new Intl.Segmenter('zh-CN', { granularity: 'word' });
  const words = [];
  for (const item of seg.segment(cleaned)) {
    const w = normalizePhrase(item.segment);
    if (!w) continue;
    if (!/^[\u4e00-\u9fff0-9a-z]+$/i.test(w)) continue;
    if (w.length < 2 || w.length > 12) continue;
    if (STOP_WORDS.has(w)) continue;
    words.push(w);
  }

  return words;
}

function extractKeywordCandidates(title) {
  return [...segmentTitle(title), ...extractLeadPhrases(title)];
}

function analyzeKeywords(notes, topN = 20) {
  const map = new Map();

  for (const note of notes) {
    const words = extractKeywordCandidates(note.title);
    const unique = new Set(words);

    for (const w of unique) {
      if (STOP_WORDS.has(w)) continue;
      const prev = map.get(w) || { keyword: w, count: 0, maxLike: 0 };
      prev.count += 1;
      if (note.likeCount > prev.maxLike) prev.maxLike = note.likeCount;
      map.set(w, prev);
    }
  }

  return Array.from(map.values())
    .sort((a, b) => b.count - a.count || b.maxLike - a.maxLike || a.keyword.length - b.keyword.length)
    .slice(0, topN);
}

function buildNoteUrl(card, noteId) {
  const share = card?.share_info || card?.shareInfo || {};
  const shareUrl = share.universal_link || share.link || share.url || '';
  if (typeof shareUrl === 'string' && shareUrl.includes('xiaohongshu.com')) {
    return shareUrl;
  }

  const xsecToken = card?.xsec_token || card?.xsecToken || '';
  if (xsecToken) {
    return `https://www.xiaohongshu.com/explore/${noteId}?xsec_token=${encodeURIComponent(xsecToken)}&xsec_source=pc_feed`;
  }

  return `https://www.xiaohongshu.com/explore/${noteId}`;
}

function flattenHomefeedItems(payload) {
  const out = [];
  const items = payload?.data?.items || payload?.items || [];

  for (const item of items) {
    const card = item?.note_card || item?.noteCard || item?.note || item;
    if (!card) continue;

    const noteId = card.note_id || card.noteId || item?.id || item?.note_id;
    if (!noteId) continue;

    const title = (card.display_title || card.title || '').trim();
    const interact = card.interact_info || card.interactInfo || {};

    const likeCount = normalizeNumber(interact.liked_count || interact.like_count || card.liked_count || card.like_count);
    const collectCount = normalizeNumber(interact.collected_count || interact.collect_count || card.collected_count || card.collect_count);
    const shareCount = normalizeNumber(interact.share_count || card.share_count);

    const ts = parseTimestamp(
      card.time || card.publish_time || card.publishTime || card.last_update_time || card.lastUpdateTime ||
      item?.publish_time || item?.time
    );

    out.push({
      noteId: String(noteId),
      title,
      likeCount,
      collectCount,
      shareCount,
      publishTime: ts,
      publishAt: toISO(ts),
      type: card.type || item?.model_type || 'unknown',
      url: buildNoteUrl(card, noteId)
    });
  }

  return out;
}

function hasAuthState() {
  return fssync.existsSync(AUTH_STATE_FILE);
}

async function waitForLogin(page, timeoutMs = 180000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const cookies = await page.context().cookies('https://www.xiaohongshu.com');
    const ok = cookies.some((c) => ['web_session', 'a1'].includes(c.name) && c.value);
    if (ok) return true;
    await page.waitForTimeout(1500);
  }
  return false;
}

async function createCrawlerContext() {
  const browser = await chromium.launch({
    headless: false,
    channel: 'msedge'
  });

  const context = await browser.newContext({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1360, height: 900 },
    ...(hasAuthState() ? { storageState: AUTH_STATE_FILE } : {})
  });

  return { browser, context };
}

function calcPriorityScore(title) {
  const text = normalizePhrase(title).replace(/[^\u4e00-\u9fff0-9a-z]/gi, '');
  if (!text) return 0;

  let score = 0;
  if (text.includes('ai音乐') || (text.includes('ai') && text.includes('音乐'))) score += 5;
  if (text.includes('ai')) score += 2;
  if (text.includes('音乐')) score += 2;
  if (text.includes('英语')) score += 2;
  if (text.includes('钢琴')) score += 2;
  if (text.includes('吉他')) score += 2;
  return score;
}

function applyPriorityMix(notes, finalLimit) {
  const scored = notes.map((n) => ({ ...n, priorityScore: calcPriorityScore(n.title) }));

  const priority = scored
    .filter((n) => n.priorityScore > 0)
    .sort((a, b) => b.priorityScore - a.priorityScore || b.likeCount - a.likeCount);

  const others = scored
    .filter((n) => n.priorityScore === 0)
    .sort((a, b) => b.likeCount - a.likeCount);

  const targetPriority = Math.min(priority.length, Math.ceil(finalLimit * PRIORITY_RATIO));
  const selected = [...priority.slice(0, targetPriority)];

  let left = finalLimit - selected.length;
  if (left > 0) {
    selected.push(...others.slice(0, left));
  }

  left = finalLimit - selected.length;
  if (left > 0 && priority.length > targetPriority) {
    selected.push(...priority.slice(targetPriority, targetPriority + left));
  }

  return {
    notes: selected.slice(0, finalLimit),
    priorityCount: selected.filter((n) => n.priorityScore > 0).length
  };
}

async function crawlXhsHot({ limit = 500, days = 30 }) {
  const { browser, context } = await createCrawlerContext();
  const page = await context.newPage();
  const byId = new Map();

  page.on('response', async (response) => {
    try {
      if (!response.url().includes('/api/sns/web/v1/homefeed')) return;
      const json = await response.json();
      const notes = flattenHomefeedItems(json);

      for (const n of notes) {
        if (!n.noteId) continue;
        const prev = byId.get(n.noteId);
        if (!prev || n.likeCount > prev.likeCount) byId.set(n.noteId, n);
      }
    } catch (_) {
      // Ignore parse failures.
    }
  });

  await page.goto('https://www.xiaohongshu.com/explore', { waitUntil: 'domcontentloaded', timeout: 120000 });
  const loggedIn = await waitForLogin(page, 180000);
  if (!loggedIn) {
    await context.close();
    await browser.close();
    throw new Error('未检测到登录成功。请在弹出的窗口完成登录后重试。');
  }

  await context.storageState({ path: AUTH_STATE_FILE });
  await page.waitForTimeout(2500);

  const now = Date.now();
  const minTs = now - days * 24 * 60 * 60 * 1000;
  const maxScroll = Math.max(120, Math.ceil(limit * 1.2));

  for (let i = 0; i < maxScroll; i += 1) {
    await page.mouse.wheel(0, 2200);
    await page.waitForTimeout(1000);

    const recentCount = Array.from(byId.values()).filter((n) => !n.publishTime || n.publishTime >= minTs).length;
    if (recentCount >= limit) break;
  }

  await context.close();
  await browser.close();

  return Array.from(byId.values())
    .filter((n) => n.title && n.url)
    .filter((n) => !n.publishTime || n.publishTime >= minTs)
    .filter((n) => n.likeCount >= MIN_LIKES)
    .sort((a, b) => b.likeCount - a.likeCount)
    .slice(0, limit);
}

async function saveRunResult(payload) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const dir = path.join(HISTORY_ROOT, day);

  await fs.mkdir(dir, { recursive: true });

  const noteFile = path.join(dir, `notes-${stamp}.json`);
  const keywordFile = path.join(dir, `keywords-${stamp}.json`);
  const metaFile = path.join(dir, `meta-${stamp}.json`);

  await fs.writeFile(noteFile, JSON.stringify(payload.notes, null, 2), 'utf8');
  await fs.writeFile(keywordFile, JSON.stringify(payload.keywords, null, 2), 'utf8');
  await fs.writeFile(metaFile, JSON.stringify(payload.meta, null, 2), 'utf8');

  return { dir, noteFile, keywordFile, metaFile };
}

app.post('/api/run', async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.body?.limit) || 500, 100), 1000);
    const seedLimit = Math.min(Math.max(limit * 2, 300), 1500);

    const crawled = await crawlXhsHot({ limit: seedLimit, days: 30 });
    const mixed = applyPriorityMix(crawled, limit);

    const keywords = analyzeKeywords(mixed.notes, 20);

    const meta = {
      rules: {
        minLikes: MIN_LIKES,
        priorityTerms: PRIORITY_TERMS,
        priorityRatio: PRIORITY_RATIO
      },
      crawledCount: crawled.length,
      selectedCount: mixed.notes.length,
      prioritySelectedCount: mixed.priorityCount,
      generatedAt: new Date().toISOString()
    };

    const files = await saveRunResult({ notes: mixed.notes, keywords, meta });

    res.json({
      ok: true,
      summary: {
        totalNotes: mixed.notes.length,
        keywordCount: keywords.length,
        crawledCount: crawled.length,
        priorityCount: mixed.priorityCount,
        savedDir: files.dir
      },
      files,
      notes: mixed.notes,
      keywords
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      message: error?.message || '运行失败，请检查登录状态或网络环境。'
    });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.listen(PORT, async () => {
  await fs.mkdir(HISTORY_ROOT, { recursive: true });
  await fs.mkdir(AUTH_ROOT, { recursive: true });
  console.log(`Server started: http://localhost:${PORT}`);
});
