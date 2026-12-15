#!/usr/bin/env node
/**
 * Headline Monitor — checks news RSS + YouTube every hour
 * Finds conflict-related headlines and matching videos,
 * and saves draft events for review.
 *
 * Usage: node scripts/headline-monitor.js
 */

import { createRequire } from 'module';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const require = createRequire(import.meta.url);
const {
  readJsonStrict,
  stageJson,
  commitStaged,
  cleanupStaged
} = require('./lib/io-utils.cjs');

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = __dirname;
const SEEN_FILE = join(DATA_DIR, 'seen-headlines.json');
const DRAFTS_FILE = join(DATA_DIR, 'draft-events.json');
const AUTO_EVENTS_FILE = join(DATA_DIR, '..', 'public', 'auto-events.json');
const ARCHIVE_FILE = join(DATA_DIR, '..', 'public', 'auto-events-archive.json');
const DAILY_COUNTS_FILE = join(
  DATA_DIR,
  '..',
  'public',
  'auto-events-daily-counts.json'
);

// auto-events.json (fetched by every visitor) keeps only the most recent
// HOT_WINDOW_DAYS of events; older entries move to auto-events-archive.json,
// which the client fetches lazily when the timeline scrubber goes back
// past the hot window. Keeps the runtime payload bounded forever.
const HOT_WINDOW_DAYS = 120;
const BATCH_LIMIT = 25;
const MAX_HEADLINE_AGE_DAYS = 30;
const MAX_SEEN_HEADLINES = 5000;
const FETCH_DELAY_OVERRIDE_MS =
  process.env.OBT_FETCH_DELAY_MS !== undefined &&
  Number.isFinite(Number(process.env.OBT_FETCH_DELAY_MS))
    ? Math.max(0, Number(process.env.OBT_FETCH_DELAY_MS))
    : null;

function politeDelay(defaultMs) {
  const ms = FETCH_DELAY_OVERRIDE_MS ?? defaultMs;
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

const ARGS = new Set(process.argv.slice(2));
const PROMOTE_ONLY = ARGS.has('--promote-only');
const SHOULD_PUBLISH =
  PROMOTE_ONLY || ARGS.has('--publish') || !ARGS.has('--drafts-only');
const PROMOTE_DRAFTS = PROMOTE_ONLY || ARGS.has('--promote-drafts');

const TRUSTED_OUTLETS = new Set([
  'reuters',
  'associated press',
  'ap',
  'ap news',
  'bbc',
  'bbc news',
  'al jazeera',
  'al jazeera english',
  'the guardian',
  'guardian.co.uk',
  'theguardian.com',
  'cnn',
  'france 24',
  'bloomberg',
  'bloomberg news',
  'cnbc',
  'the new york times',
  'new york times',
  'the washington post',
  'washington post',
  'the wall street journal',
  'wall street journal',
  'wsj',
  'un news',
  'pbs',
  'pbs news',
  'pbs newshour',
  'npr',
  'financial times',
  'the economist',
  'economist',
  'times of israel',
  'the times of israel',
  'haaretz',
  'jerusalem post',
  'the jerusalem post',
  'middle east eye',
  'anadolu',
  'anadolu agency',
  'anadolu ajansi',
  'anadolu ajansı',
  'le monde',
  'al-monitor',
  'al monitor',
  'politico',
  'foreign policy',
  'axios',
  'cbs news',
  'abc news',
  'nbc news',
  'sky news',
  'dw',
  'dw news',
  'dw.com',
  'deutsche welle',
  'euronews'
]);

// ── Search queries for Google News RSS ──
const NEWS_QUERIES = [
  'Israel Iran war',
  'Gaza conflict',
  'Middle East oil disruption',
  'Strait of Hormuz',
  'Yemen Houthi attacks shipping',
  'Iran nuclear facilities',
  'oil price surge conflict',
  'Israel Lebanon Hezbollah',
  'Gaza ceasefire',
  'Iran retaliation Israel'
];

// ── YouTube video corpus ──
// Primary source: uploads RSS feeds for major English-language news
// channels (no API key, no scraping — feed URL is stable and public).
// Channel IDs verified against each channel's own page; if a feed starts
// 404ing, correct the ID here. If the feeds are unreachable (some CI
// networks block them), video matching falls back to the legacy
// search-page path and logs a warning when both yield nothing.
const YT_CHANNELS = [
  'UC16niRr50-MSBwiO3YDb3RA', // BBC News
  'UCNye-wNBqNL5ZzHSJj3l8Bg', // Al Jazeera English
  'UCCCPCZNChQdGa9EkATeye4g', // FRANCE 24 English
  'UChqUTb7kYRX8-EiaN3XFrSQ', // Reuters
  'UCbbS1GE942k3UVqpLklyhIA', // DW News
  'UCkFclpi8U9VJjfxLYoms7Aw' // Sky News
];

const YT_FEED_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9'
};

// ── Category detection (maps strictly to EventCategory in conflict-events.ts) ──
const CATEGORY_RULES = [
  {
    pattern:
      /refiner|pipeline|oil field|gas field|lng|ras tanura|abqaiq|kharg|south pars|ras laffan|bapco|mina al-ahmadi|fujairah|natanz|fordow|arak|bushehr/i,
    category: 'facility_damage'
  },
  {
    pattern:
      /houthi|shipping|strait|hormuz|bab.el|tanker|maritime|red sea|vessel|cargo ship/i,
    category: 'chokepoint'
  },
  {
    pattern:
      /ceasefire|peace|negotiat|diplomat|UN\b|united nations|treaty|talks|envoy|summit/i,
    category: 'diplomatic'
  },
  {
    pattern: /retaliat|response|counter-strike|vows revenge|hits back/i,
    category: 'retaliation'
  },
  {
    pattern:
      /strike|bomb|attack|missile|drone|raid|airstrike|shelling|intercept/i,
    category: 'military_strike'
  },
  {
    pattern:
      /humanitarian|famine|aid|hospital|refugee|displaced|unicef|unrwa|ocha|red cross|civilian toll/i,
    category: 'humanitarian'
  },
  {
    pattern:
      /escalat|nuclear|enrichment|sanction|oil price|crude|barrel|inflation|troops|mobiliz/i,
    category: 'escalation'
  }
];

const VALID_CATEGORIES = new Set([
  'military_strike',
  'facility_damage',
  'chokepoint',
  'diplomatic',
  'escalation',
  'retaliation',
  'humanitarian'
]);

function normalizeCategory(cat, title = '', description = '') {
  if (VALID_CATEGORIES.has(cat)) return cat;
  const legacyMap = {
    infrastructure: 'facility_damage',
    nuclear: 'facility_damage',
    shipping: 'chokepoint',
    diplomacy: 'diplomatic',
    economic: 'escalation'
  };
  if (cat && legacyMap[cat]) return legacyMap[cat];
  return detectCategory(title, description);
}

function detectCategory(title, description = '') {
  const text = `${title} ${description}`;
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(text)) return rule.category;
  }
  return 'escalation';
}

// ── Middle East Location & Energy Facility Gazetteer ──
const LOCATION_GAZETTEER = [
  // Curated Energy & Nuclear Facilities
  {
    pattern: /ras tanura/i,
    lat: 26.643,
    lng: 50.158,
    zoom: 11,
    facilityId: 'ras-tanura'
  },
  {
    pattern: /abqaiq/i,
    lat: 25.937,
    lng: 49.681,
    zoom: 11,
    facilityId: 'abqaiq'
  },
  {
    pattern: /kharg island/i,
    lat: 29.233,
    lng: 50.324,
    zoom: 11,
    facilityId: 'kharg-island'
  },
  {
    pattern: /south pars/i,
    lat: 27.5,
    lng: 52.0,
    zoom: 9,
    facilityId: 'south-pars'
  },
  {
    pattern: /ras laffan/i,
    lat: 25.926,
    lng: 51.535,
    zoom: 11,
    facilityId: 'ras-laffan'
  },
  {
    pattern: /bapco|sitra/i,
    lat: 26.155,
    lng: 50.614,
    zoom: 12,
    facilityId: 'bapco-sitra'
  },
  {
    pattern: /mina al-ahmadi|ahmadi refinery/i,
    lat: 29.067,
    lng: 48.133,
    zoom: 11,
    facilityId: 'mina-al-ahmadi'
  },
  {
    pattern: /fujairah/i,
    lat: 25.128,
    lng: 56.326,
    zoom: 11,
    facilityId: 'fujairah-oil-zone'
  },
  {
    pattern: /shah gas/i,
    lat: 22.933,
    lng: 53.883,
    zoom: 10,
    facilityId: 'shah-gas-field'
  },
  {
    pattern: /yanbu|samref/i,
    lat: 23.989,
    lng: 38.221,
    zoom: 11,
    facilityId: 'samref-yanbu'
  },
  {
    pattern: /jubail|satorp/i,
    lat: 27.011,
    lng: 49.658,
    zoom: 11,
    facilityId: 'jubail-petrochem'
  },
  {
    pattern: /ghawar/i,
    lat: 25.433,
    lng: 49.583,
    zoom: 9,
    facilityId: 'ghawar'
  },
  {
    pattern: /al hosn|habshan/i,
    lat: 23.867,
    lng: 53.65,
    zoom: 10,
    facilityId: 'al-hosn-gas'
  },
  {
    pattern: /haifa/i,
    lat: 32.794,
    lng: 35.034,
    zoom: 11,
    facilityId: 'haifa-refinery'
  },
  { pattern: /natanz/i, lat: 33.724, lng: 51.727, zoom: 11 },
  { pattern: /fordow/i, lat: 34.884, lng: 50.996, zoom: 11 },
  { pattern: /isfahan/i, lat: 32.655, lng: 51.667, zoom: 9 },
  { pattern: /bushehr/i, lat: 28.829, lng: 50.886, zoom: 10 },
  { pattern: /arak/i, lat: 34.374, lng: 49.241, zoom: 10 },
  // Chokepoints
  {
    pattern: /hormuz/i,
    lat: 26.566,
    lng: 56.25,
    zoom: 8,
    facilityId: 'strait-of-hormuz'
  },
  {
    pattern: /bab el-mandeb|bab al-mandab|red sea/i,
    lat: 12.583,
    lng: 43.333,
    zoom: 7,
    facilityId: 'bab-el-mandeb'
  },
  { pattern: /suez canal/i, lat: 30.585, lng: 32.265, zoom: 8 },
  // Cities & Conflict Theaters
  { pattern: /rafah/i, lat: 31.297, lng: 34.243, zoom: 12 },
  { pattern: /khan younis/i, lat: 31.346, lng: 34.303, zoom: 12 },
  { pattern: /gaza/i, lat: 31.501, lng: 34.467, zoom: 10 },
  {
    pattern: /west bank|jenin|nablus|ramallah|tulkarm/i,
    lat: 32.221,
    lng: 35.254,
    zoom: 9
  },
  { pattern: /tel aviv/i, lat: 32.085, lng: 34.782, zoom: 10 },
  { pattern: /jerusalem/i, lat: 31.768, lng: 35.214, zoom: 11 },
  { pattern: /beirut/i, lat: 33.894, lng: 35.502, zoom: 11 },
  {
    pattern: /lebanon|hezbollah|tyre|sidon|litani/i,
    lat: 33.366,
    lng: 35.433,
    zoom: 8
  },
  { pattern: /damascus|syria|aleppo/i, lat: 33.514, lng: 36.276, zoom: 8 },
  { pattern: /baghdad|iraq/i, lat: 33.315, lng: 44.366, zoom: 7 },
  {
    pattern: /sanaa|hodeidah|yemen|houthi/i,
    lat: 15.369,
    lng: 44.191,
    zoom: 7
  },
  { pattern: /riyadh|saudi/i, lat: 24.714, lng: 46.675, zoom: 6 },
  {
    pattern: /abu dhabi|dubai|\buae\b|emirates/i,
    lat: 24.454,
    lng: 54.377,
    zoom: 7
  },
  { pattern: /doha|qatar/i, lat: 25.285, lng: 51.531, zoom: 8 },
  { pattern: /kuwait/i, lat: 29.376, lng: 47.977, zoom: 8 },
  { pattern: /bahrain|manama/i, lat: 26.228, lng: 50.586, zoom: 9 },
  { pattern: /tehran|iran|irgc/i, lat: 35.689, lng: 51.389, zoom: 6 },
  { pattern: /israel|idf|netanyahu/i, lat: 31.768, lng: 34.851, zoom: 7 }
];

const FACILITY_IMPACT_CATEGORIES = new Set([
  'facility_damage',
  'chokepoint',
  'military_strike',
  'retaliation'
]);

const FACILITY_IMPACT_PATTERN =
  /\b(strike|strikes|struck|hit|hits|bomb|bombed|bombing|attack|attacked|attacks|missile|missiles|drone|drones|fire|fires|ablaze|blaze|inferno|explod\w*|explosion|explosions|blast|blasts|damage|damaged|destroy\w*|shutdown|shut\s+down|halt|halted|offline|suspend|suspended|blockade|closed|closure|mine|mines|seize|seized|sabotage|shelling|raid|airstrike|airstrikes|burn|burning|projectile|sunk|disabled)\b/i;

function shouldAttachFacilityId(title, description = '', category = '') {
  if (!FACILITY_IMPACT_CATEGORIES.has(category)) return false;
  return FACILITY_IMPACT_PATTERN.test(`${title} ${description}`);
}

function geocodeHeadline(title, description = '') {
  const text = `${title} ${description}`;
  for (const loc of LOCATION_GAZETTEER) {
    if (loc.pattern.test(text)) {
      return {
        lat: loc.lat,
        lng: loc.lng,
        zoom: loc.zoom || 7,
        ...(loc.facilityId ? { facilityId: loc.facilityId } : {})
      };
    }
  }
  // Regional default (central Persian Gulf / Middle East)
  return { lat: 29.5, lng: 48.5, zoom: 5 };
}

// ── Load/save seen headlines ──
function loadSeen() {
  const parsed = readJsonStrict(SEEN_FILE, {
    allowMissing: true,
    defaultValue: [],
    assertShape: (d) =>
      Array.isArray(d) && d.every((entry) => typeof entry === 'string')
  });
  return new Set(parsed);
}

function loadDrafts() {
  return readJsonStrict(DRAFTS_FILE, {
    allowMissing: true,
    defaultValue: [],
    assertShape: Array.isArray
  });
}

// ── Fetch Google News RSS ──
async function fetchGoogleNewsRSS(query) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'OilBurnTracker-Monitor/1.0' },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      return { ok: false, items: [], error: `HTTP ${res.status}` };
    }
    const xml = await res.text();
    return { ok: true, items: parseRSSItems(xml), error: null };
  } catch (e) {
    console.error(`  RSS fetch failed for "${query}": ${e.message}`);
    return {
      ok: false,
      items: [],
      error: e instanceof Error ? e.message : String(e)
    };
  }
}

function safeParsePubDate(pubDate, fallbackIso = new Date().toISOString()) {
  if (!pubDate) return fallbackIso;
  const parsed = new Date(pubDate);
  return Number.isNaN(parsed.getTime()) ? fallbackIso : parsed.toISOString();
}

function parseRSSItems(xml) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const title = extractTag(block, 'title');
    const link = extractTag(block, 'link');
    const pubDate = extractTag(block, 'pubDate');
    const source = extractTag(block, 'source');
    if (title && link) {
      items.push({
        title: decodeHTMLEntities(title),
        link,
        pubDate: safeParsePubDate(pubDate),
        source: source ? decodeHTMLEntities(source) : ''
      });
    }
  }
  return items;
}

function extractTag(xml, tag) {
  // Handle CDATA
  const cdataRegex = new RegExp(
    `<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`,
    'i'
  );
  const cdataMatch = xml.match(cdataRegex);
  if (cdataMatch) return cdataMatch[1].trim();

  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i');
  const m = xml.match(regex);
  return m ? m[1].trim() : '';
}

const NAMED_HTML_ENTITIES = {
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  ndash: '–',
  mdash: '—',
  hellip: '…'
};

function decodeCodePoint(codePoint, fallback) {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return fallback;
  }
  // Normalize smart quotes to straight ASCII to keep titles/dedup keys consistent
  if (codePoint === 0x2018 || codePoint === 0x2019) return "'";
  if (codePoint === 0x201c || codePoint === 0x201d) return '"';
  if (codePoint === 0x00a0) return ' ';
  return String.fromCodePoint(codePoint);
}

function decodeHTMLEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex) =>
      decodeCodePoint(parseInt(hex, 16), match)
    )
    .replace(/&#(\d+);/g, (match, dec) =>
      decodeCodePoint(parseInt(dec, 10), match)
    )
    .replace(/&([a-zA-Z]+);/g, (match, name) => {
      const lower = name.toLowerCase();
      if (lower === 'amp') return match;
      return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)
        ? NAMED_HTML_ENTITIES[lower]
        : match;
    })
    .replace(/&amp;/gi, '&');
}

// ── YouTube corpus: fetch uploads RSS for each curated channel ──
async function fetchChannelCorpus() {
  const videos = [];
  const seen = new Set();
  let failedFeeds = 0;
  for (const channelId of YT_CHANNELS) {
    try {
      const res = await fetch(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
        {
          headers: YT_FEED_HEADERS,
          signal: AbortSignal.timeout(15000)
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();
      // Atom uploads feed: <entry><id>yt:video:VIDEOID</id><title>…</title>
      const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
      let m;
      while ((m = entryRegex.exec(xml)) !== null) {
        const block = m[1];
        const videoId = (extractTag(block, 'id') || '').replace(
          'yt:video:',
          ''
        );
        const title = decodeHTMLEntities(extractTag(block, 'title') || '');
        if (videoId && title && !seen.has(videoId)) {
          seen.add(videoId);
          videos.push({
            videoId,
            title,
            url: `https://www.youtube.com/watch?v=${videoId}`
          });
        }
      }
    } catch (e) {
      failedFeeds++;
      console.warn(`  YouTube feed unavailable for ${channelId}: ${e.message}`);
    }
    await politeDelay(400);
  }
  if (failedFeeds === YT_CHANNELS.length) {
    console.warn(
      '  WARNING: all YouTube channel feeds failed — video matching will use the legacy search fallback.'
    );
  }
  return videos;
}

// ── Match a headline against the corpus by token overlap ──
const MATCH_STOPWORDS = new Set(
  (
    'the a an in on at to for of and or but is are was were has have had with ' +
    'new video live news update latest says report reports after over into'
  ).split(' ')
);

function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !MATCH_STOPWORDS.has(w));
}

function matchFromCorpus(headline, corpus) {
  const headlineTokens = new Set(tokenize(headline));
  let best = null;
  let bestHits = 0;
  for (const video of corpus) {
    const titleTokens = new Set(tokenize(video.title || ''));
    let hits = 0;
    for (const w of titleTokens) if (headlineTokens.has(w)) hits++;
    // Require at least two distinct significant shared tokens so repeated
    // single words or unrelated same-topic videos don't attach
    if (hits >= 2 && hits > bestHits) {
      bestHits = hits;
      best = video;
    }
  }
  return best;
}

// ── Legacy fallback: YouTube search page scraping ──
// Only used when the RSS corpus is empty (blocked network). YouTube
// changes its markup often — expect this to break; the corpus is the
// durable path.
async function searchYouTube(query) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=CAI%253D`;
  try {
    const res = await fetch(url, {
      headers: YT_FEED_HEADERS,
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) return [];
    const html = await res.text();

    const videoIds = [];
    const idRegex = /"videoId":"([a-zA-Z0-9_-]{11})"/g;
    let m;
    const seen = new Set();
    while ((m = idRegex.exec(html)) !== null) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        videoIds.push(m[1]);
      }
      if (videoIds.length >= 5) break;
    }

    const results = [];
    for (const vid of videoIds) {
      const titleRegex = new RegExp(
        `"videoId":"${vid}"[^}]*?"title":\\{"runs":\\[\\{"text":"([^"]+)"`,
        's'
      );
      const tm = html.match(titleRegex);
      results.push({
        videoId: vid,
        title: tm ? decodeHTMLEntities(tm[1]) : '',
        url: `https://www.youtube.com/watch?v=${vid}`
      });
    }
    return results;
  } catch (e) {
    console.error(`  YouTube search failed for "${query}": ${e.message}`);
    return [];
  }
}

// ── Find best YouTube match for a headline ──
let YT_CORPUS = [];

async function findVideoForHeadline(
  headline,
  corpus = YT_CORPUS,
  fallbackSearch = searchYouTube
) {
  // Prefer the RSS corpus (verified channels, durable endpoint).
  // Only fall back to legacy HTML scraping when the entire RSS corpus failed to load.
  if (corpus.length > 0) {
    return matchFromCorpus(headline, corpus);
  }

  // Fallback: simplify headline into a search query
  const searchQuery = headline
    .replace(
      /\b(the|a|an|in|on|at|to|for|of|and|or|but|is|are|was|were|has|have|had|with)\b/gi,
      ''
    )
    .replace(/[^\w\s]/g, '')
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join(' ');

  const results = await fallbackSearch(searchQuery);
  if (results.length > 0) {
    return matchFromCorpus(headline, results);
  }
  return null;
}

// ── Generate event ID from title ──
function generateEventId(title, date = '') {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .trim()
    .split(/\s+/)
    .slice(0, 5)
    .join('-');
  return date ? `auto-${slug}-${date}` : `auto-${slug}`;
}

function cleanHeadlineTitle(title, source = '') {
  let cleaned = title.trim();
  if (source) {
    const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\s*[-–|]\\s*${escaped}$`, 'i'), '');
  }
  cleaned = cleaned.replace(/\s*[-–|]\s*[A-Za-z0-9 .,'&]+\.[a-z]{2,4}$/i, '');
  return cleaned.trim();
}

function isTrustedSource(source = '') {
  const outlet = String(source || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,;:]+$/, '');
  if (!outlet) return false;
  return TRUSTED_OUTLETS.has(outlet);
}

/**
 * Deduplicate RSS items across queries, discard stale entries, and prioritize
 * trusted outlets and newest timestamps without mutating seenSet.
 */
function selectHeadlinesBatch(
  allItems,
  seenSet,
  {
    maxItems = BATCH_LIMIT,
    maxAgeDays = MAX_HEADLINE_AGE_DAYS,
    nowMs = Date.now()
  } = {}
) {
  const cutoffMs = nowMs - maxAgeDays * 86400000;
  const dedupedByKey = new Map();

  for (const item of allItems) {
    if (!item?.title) continue;
    const key = item.title.toLowerCase().trim();
    if (!key || seenSet.has(key)) continue;

    const pubMs = Date.parse(item.pubDate || '');
    if (Number.isFinite(pubMs) && pubMs < cutoffMs) continue;

    const existing = dedupedByKey.get(key);
    if (!existing) {
      dedupedByKey.set(key, item);
      continue;
    }

    const existingTrusted = isTrustedSource(existing.source, existing.title);
    const nextTrusted = isTrustedSource(item.source, item.title);
    const existingMs = Date.parse(existing.pubDate || '') || 0;
    const nextMs = Number.isFinite(pubMs) ? pubMs : 0;
    if (
      (nextTrusted && !existingTrusted) ||
      (nextTrusted === existingTrusted && nextMs > existingMs)
    ) {
      dedupedByKey.set(key, item);
    }
  }

  const candidates = [...dedupedByKey.values()].sort((a, b) => {
    const aTrusted = isTrustedSource(a.source, a.title) ? 1 : 0;
    const bTrusted = isTrustedSource(b.source, b.title) ? 1 : 0;
    if (aTrusted !== bTrusted) return bTrusted - aTrusted;
    const aMs = Date.parse(a.pubDate || '') || 0;
    const bMs = Date.parse(b.pubDate || '') || 0;
    return bMs - aMs;
  });

  return {
    selected: candidates.slice(0, maxItems),
    totalNew: candidates.length
  };
}

function loadAutoEvents() {
  return readJsonStrict(AUTO_EVENTS_FILE, {
    allowMissing: true,
    defaultValue: [],
    assertShape: Array.isArray
  });
}

function loadArchiveEvents() {
  return readJsonStrict(ARCHIVE_FILE, {
    allowMissing: true,
    defaultValue: [],
    assertShape: Array.isArray
  });
}

// Split events into a bounded hot window and a cumulative archive without
// performing unvalidated partial writes.
function capAndArchive(events, existingArchive = loadArchiveEvents()) {
  const cutoff = new Date(Date.now() - HOT_WINDOW_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const hot = events.filter((e) => e.date >= cutoff);
  const agedOut = events.filter((e) => e.date < cutoff);
  if (agedOut.length === 0) {
    return { hot, archive: existingArchive, archived: 0 };
  }

  const archive = [...existingArchive];
  const ids = new Set(archive.map((e) => e.id));
  for (const e of agedOut) {
    if (!ids.has(e.id)) {
      archive.push(e);
      ids.add(e.id);
    }
  }
  archive.sort((a, b) => a.date.localeCompare(b.date));
  return { hot, archive, archived: agedOut.length };
}

const SEVERE_EVENT_CATEGORIES = new Set([
  'escalation',
  'retaliation',
  'military_strike'
]);

function buildDailyEventCounts(
  hotEvents,
  archiveEvents = [],
  generatedAt = new Date().toISOString()
) {
  const seenIds = new Set();
  const seenKeys = new Set();
  const byDate = {};

  for (const event of [...archiveEvents, ...hotEvents]) {
    if (
      !event ||
      typeof event.id !== 'string' ||
      typeof event.date !== 'string'
    ) {
      continue;
    }
    if (event.id.startsWith('auto-daily-')) continue;
    const dedupKey = `${event.date}|${String(event.title || '')
      .trim()
      .toLowerCase()}`;
    if (seenIds.has(event.id) || seenKeys.has(dedupKey)) continue;
    seenIds.add(event.id);
    seenKeys.add(dedupKey);

    let bucket = byDate[event.date];
    if (!bucket) {
      bucket = { total: 0, severe: 0, byCategory: {} };
      byDate[event.date] = bucket;
    }
    bucket.total += 1;
    if (SEVERE_EVENT_CATEGORIES.has(event.category)) {
      bucket.severe += 1;
    }
    const cat = event.category || 'unknown';
    bucket.byCategory[cat] = (bucket.byCategory[cat] || 0) + 1;
  }

  const countsByDate = {};
  for (const date of Object.keys(byDate).sort()) {
    countsByDate[date] = byDate[date];
  }

  return {
    schemaVersion: 1,
    generatedAt,
    countsByDate
  };
}

function validatePublishedBatch(hot, archive) {
  const hotIds = new Set();
  for (const ev of hot) {
    if (!ev || typeof ev.id !== 'string' || !ev.id) {
      throw new Error('Staged auto-events entry missing id');
    }
    if (hotIds.has(ev.id)) {
      throw new Error(`Duplicate id in staged auto-events: ${ev.id}`);
    }
    hotIds.add(ev.id);
  }
  const archiveIds = new Set();
  for (const ev of archive) {
    if (!ev || typeof ev.id !== 'string' || !ev.id) {
      throw new Error('Staged archive entry missing id');
    }
    if (archiveIds.has(ev.id)) {
      throw new Error(`Duplicate id in staged archive: ${ev.id}`);
    }
    if (hotIds.has(ev.id)) {
      throw new Error(`Staged hot/archive id overlap: ${ev.id}`);
    }
    archiveIds.add(ev.id);
  }
}

function toPublishedEvent(draft) {
  const cleanTitle = cleanHeadlineTitle(draft.title, draft.source);
  const geo =
    draft.lat && draft.lng
      ? {
          lat: draft.lat,
          lng: draft.lng,
          ...(draft.zoom ? { zoom: draft.zoom } : {}),
          ...(draft.facilityId ? { facilityId: draft.facilityId } : {})
        }
      : geocodeHeadline(cleanTitle, draft.description);
  const category = normalizeCategory(
    draft.category,
    cleanTitle,
    draft.description
  );
  const attachFacility =
    geo.facilityId &&
    shouldAttachFacilityId(cleanTitle, draft.description || '', category);

  const event = {
    id: draft.id.startsWith('auto-') ? draft.id : `auto-${draft.id}`,
    date: draft.date,
    title: cleanTitle,
    category,
    description:
      draft.description ||
      `Via ${draft.source || 'news'}. Auto-detected by headline monitor.`,
    lat: geo.lat,
    lng: geo.lng,
    ...(attachFacility ? { facilityId: geo.facilityId } : {}),
    ...(draft.sourceUrl ? { sourceUrl: draft.sourceUrl } : {}),
    ...(Array.isArray(draft.mediaUrls) && draft.mediaUrls.length > 0
      ? { mediaUrls: draft.mediaUrls }
      : {})
  };
  return event;
}

function mergeIntoAutoEvents(
  existingAuto,
  candidateEvents,
  archivedEvents = []
) {
  const allKnown = [...existingAuto, ...archivedEvents];
  const seenKeys = new Set(
    allKnown.map((e) => `${e.date}|${e.title.trim().toLowerCase()}`)
  );
  const usedIds = new Set(allKnown.map((e) => e.id));
  let added = 0;

  for (const candidate of candidateEvents) {
    const key = `${candidate.date}|${candidate.title.trim().toLowerCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    let id = candidate.id;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${candidate.id}-${candidate.date}-${suffix}`;
      suffix++;
    }
    usedIds.add(id);

    existingAuto.push({ ...candidate, id });
    added++;
  }

  existingAuto.sort((a, b) => a.date.localeCompare(b.date));
  return added;
}

// ── Main ──
async function main() {
  console.log(`[${new Date().toISOString()}] Headline Monitor starting...`);

  const seen = loadSeen();
  const drafts = loadDrafts();
  const autoEvents = loadAutoEvents();
  const archivedEvents = SHOULD_PUBLISH ? loadArchiveEvents() : [];

  const lastEventDate = autoEvents.at(-1)?.date ?? 'none';
  const lastDraftFetch = drafts.at(-1)?.fetchedAt ?? 'none';
  console.log(
    `  Last recorded updates — published event: ${lastEventDate}, draft fetch: ${lastDraftFetch}`
  );

  const newHeadlines = [];
  const candidatesToPublish = [];
  let promotedDraftsCount = 0;

  // Optional: promote existing trusted drafts from draft-events.json
  if (PROMOTE_DRAFTS) {
    for (const d of drafts) {
      if (d.status !== 'published' && isTrustedSource(d.source, d.title)) {
        d.status = 'published';
        promotedDraftsCount++;
      }
      if (isTrustedSource(d.source, d.title)) {
        candidatesToPublish.push(toPublishedEvent(d));
      }
    }
  }

  let selected = [];
  if (!PROMOTE_ONLY) {
    // 0. Build the YouTube corpus once (channel uploads RSS — optional enrichment)
    console.log('  Building YouTube video corpus from channel feeds...');
    YT_CORPUS = await fetchChannelCorpus();
    console.log(
      `  Corpus: ${YT_CORPUS.length} recent videos across ${YT_CHANNELS.length} channels`
    );

    // 1. Fetch news from all queries (at least one RSS query must succeed)
    console.log('  Fetching news RSS feeds...');
    const allItems = [];
    let rssOkCount = 0;
    const rssErrors = [];
    for (const query of NEWS_QUERIES) {
      const result = await fetchGoogleNewsRSS(query);
      if (result.ok) {
        rssOkCount++;
        allItems.push(...result.items);
      } else {
        rssErrors.push(`${query}: ${result.error}`);
      }
      // Small delay to be respectful
      await politeDelay(300);
    }

    if (rssOkCount === 0) {
      throw new Error(
        `All ${NEWS_QUERIES.length} news RSS queries failed (${rssErrors[0] || 'unknown'}); preserving existing datasets`
      );
    }
    if (rssErrors.length > 0) {
      console.warn(
        `  WARNING: ${rssErrors.length}/${NEWS_QUERIES.length} optional RSS queries failed; proceeding with ${rssOkCount} feeds`
      );
    }

    console.log(
      `  Found ${allItems.length} total items across ${rssOkCount}/${NEWS_QUERIES.length} feeds`
    );

    // 2. Deduplicate, drop stale items, and prioritize trusted + newest headlines
    const batch = selectHeadlinesBatch(allItems, seen);
    selected = batch.selected;

    console.log(
      `  ${batch.totalNew} new recent headlines after dedup; processing top ${selected.length}`
    );
  }

  // 3. For each selected headline, find a YouTube video, geocode, and create event
  const pendingSeenKeys = [];
  let videosMatched = 0;
  for (const item of selected) {
    pendingSeenKeys.push(item.title.toLowerCase().trim());
    console.log(`  Processing: ${item.title.slice(0, 60)}...`);

    const video = await findVideoForHeadline(item.title);
    if (video) videosMatched++;
    const cleanTitle = cleanHeadlineTitle(item.title, item.source);
    const category = detectCategory(cleanTitle);
    const geo = geocodeHeadline(cleanTitle);
    const dateStr = item.pubDate.slice(0, 10);

    const attachFacility =
      geo.facilityId && shouldAttachFacilityId(cleanTitle, '', category);

    const draft = {
      id: generateEventId(cleanTitle, dateStr),
      date: dateStr,
      title: cleanTitle,
      description: `Via ${item.source || 'news'}. Auto-detected by headline monitor.`,
      category,
      sourceUrl: item.link,
      source: item.source,
      fetchedAt: new Date().toISOString(),
      mediaUrls: video
        ? [{ type: 'youtube', url: video.url, label: video.title }]
        : [],
      videoMatch: video
        ? { videoId: video.videoId, title: video.title, confidence: 'auto' }
        : null,
      lat: geo.lat,
      lng: geo.lng,
      zoom: geo.zoom || 7,
      ...(attachFacility ? { facilityId: geo.facilityId } : {}),
      casualties: null,
      status: isTrustedSource(item.source, item.title) ? 'published' : 'draft'
    };

    drafts.push(draft);
    newHeadlines.push({ ...item, video, category });

    if (SHOULD_PUBLISH && isTrustedSource(item.source, item.title)) {
      candidatesToPublish.push(toPublishedEvent(draft));
    }

    // Rate limit YouTube requests only when using the legacy HTML search fallback
    if (YT_CORPUS.length === 0) {
      await politeDelay(800);
    }
  }

  // Both video paths produced nothing while headlines existed — surface it
  if (selected.length > 0 && videosMatched === 0) {
    console.warn(
      '  WARNING: no videos matched any new headline (corpus empty and search fallback failed). ' +
        'Check YT_CHANNELS feed availability and the search fallback markup.'
    );
  }

  // 4. Stage all updated artifacts, validate batch consistency, commit atomically,
  // and only advance seen-headlines.json once publication succeeds.
  const staged = [];
  try {
    let publishedCount = 0;
    let archived = 0;
    let hot = autoEvents;

    if (SHOULD_PUBLISH) {
      publishedCount =
        candidatesToPublish.length > 0
          ? mergeIntoAutoEvents(autoEvents, candidatesToPublish, archivedEvents)
          : 0;
      const capRes = capAndArchive(autoEvents, archivedEvents);
      hot = capRes.hot;
      archived = capRes.archived;
      validatePublishedBatch(hot, capRes.archive);

      if (archived > 0) {
        staged.push(stageJson(ARCHIVE_FILE, capRes.archive));
      }
      if (publishedCount > 0 || archived > 0) {
        staged.push(stageJson(AUTO_EVENTS_FILE, hot));
        staged.push(
          stageJson(
            DAILY_COUNTS_FILE,
            buildDailyEventCounts(hot, capRes.archive)
          )
        );
      }
    }

    if (selected.length > 0 || promotedDraftsCount > 0) {
      staged.push(stageJson(DRAFTS_FILE, drafts.slice(-200)));
    }

    if (selected.length > 0 && YT_CORPUS.length > 0) {
      const ytFile = join(DATA_DIR, 'youtube-latest.json');
      const stamped = YT_CORPUS.slice(0, 30).map((v) => ({
        ...v,
        fetchedAt: new Date().toISOString()
      }));
      staged.push(stageJson(ytFile, stamped));
      console.log(`  Staged ${stamped.length} recent YouTube videos`);
    }

    if (pendingSeenKeys.length > 0) {
      const nextSeen = new Set(seen);
      for (const k of pendingSeenKeys) nextSeen.add(k);
      staged.push(
        stageJson(SEEN_FILE, [...nextSeen].slice(-MAX_SEEN_HEADLINES))
      );
    }

    if (staged.length > 0) {
      commitStaged(staged);
    }

    if (archived > 0) {
      console.log(
        `  Archived ${archived} event(s) older than ${HOT_WINDOW_DAYS} days to auto-events-archive.json (${hot.length} hot remaining)`
      );
    }
    if (publishedCount > 0) {
      console.log(
        `  Published ${publishedCount} verified event(s); auto-events.json now holds ${hot.length} event(s)`
      );
    }
  } catch (err) {
    cleanupStaged(staged);
    throw err;
  }

  // 5. Log summary
  if (newHeadlines.length > 0) {
    console.log(`\n  NEW HEADLINES:`);
    newHeadlines.forEach((h, i) => {
      console.log(`  ${i + 1}. [${h.category}] ${h.title}`);
      if (h.video) console.log(`     Video: ${h.video.url}`);
    });
  } else {
    console.log('  No new headlines this run');
  }

  console.log(
    `[${new Date().toISOString()}] Done. ${newHeadlines.length} new, ${drafts.length} total drafts.`
  );
}

// Run only when executed directly; unit tests import the pure helpers
// below without triggering network fetches.
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((err) => {
    console.error(
      '[headline-monitor] Fatal:',
      err instanceof Error ? err.message : err
    );
    process.exitCode = 1;
  });
}

// ── Exports for unit tests (scripts/headline-monitor.test.mjs) ──
export {
  LOCATION_GAZETTEER,
  safeParsePubDate,
  parseRSSItems,
  extractTag,
  decodeHTMLEntities,
  detectCategory,
  normalizeCategory,
  cleanHeadlineTitle,
  generateEventId,
  geocodeHeadline,
  shouldAttachFacilityId,
  toPublishedEvent,
  mergeIntoAutoEvents,
  isTrustedSource,
  selectHeadlinesBatch,
  tokenize,
  matchFromCorpus,
  findVideoForHeadline,
  buildDailyEventCounts
};
