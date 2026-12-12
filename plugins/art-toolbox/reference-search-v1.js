import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import path from 'node:path';
import {buildContactSheet, cropImageRegion, fetchImageBuffer, prepareUploadImage} from './reference-contact-sheet-v1.js';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const referenceSearchParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ['search', 'reverse_image', 'multi_search', 'crop_image', 'download_pack'],
      description: 'search: text search on yandex/huaban/artstation/filmgrab; reverse_image: Yandex visual search by local image (with optional normalized crop); multi_search: parallel search across multiple sources (text and/or reverse image); crop_image: extract a local sub-region for focused inspection/search; download_pack: download reviewed candidate IDs into PureRef-friendly grouped folders + overview contact sheet + sources.json.'
    },
    provider: {
      type: 'string',
      enum: ['yandex', 'huaban', 'artstation', 'filmgrab'],
      description: 'search: target source provider.'
    },
    providers: {
      type: 'array',
      items: {type: 'string', enum: ['yandex', 'huaban', 'artstation', 'filmgrab']},
      description: 'multi_search: list of providers to query in parallel (defaults to ["huaban","yandex","artstation"] for text or ["yandex","artstation","huaban"] with image).'
    },
    query: {type: 'string', maxLength: 300, description: 'Text query. Keep it concise (2-4 core terms for ArtStation/Film-Grab; 1-2 short Chinese terms for Huaban; 3-6 words for Yandex).'},
    queriesByProvider: {
      type: 'object',
      additionalProperties: {type: 'string', maxLength: 300},
      description: 'multi_search: optional per-provider localized queries, e.g. {huaban:"中式屋檐", artstation:"chinese temple roof", yandex:"ancient chinese wooden roof architecture"}.'
    },
    imagePath: {type: 'string', maxLength: 4096, description: 'reverse_image / multi_search / crop_image: absolute or workspace-relative path to reference image.'},
    crop: {
      type: 'object',
      additionalProperties: false,
      required: ['x', 'y', 'width', 'height'],
      properties: {
        x: {type: 'number', minimum: 0, maximum: 0.98},
        y: {type: 'number', minimum: 0, maximum: 0.98},
        width: {type: 'number', minimum: 0.02, maximum: 1},
        height: {type: 'number', minimum: 0.02, maximum: 1}
      },
      description: 'Optional normalized crop box [0..1] to focus reverse_image search on a specific detail (e.g. roof eaves, glowing eye, prop joint).'
    },
    page: {type: 'integer', minimum: 1, maximum: 10, description: 'search: 1-based page number (default 1).'},
    limit: {type: 'integer', minimum: 1, maximum: 24, description: 'Maximum candidates to return & render onto the numbered contact sheet (default 12).'},
    minWidth: {type: 'integer', minimum: 0, maximum: 4000, description: 'Filter out tiny thumbnails narrower than minWidth pixels when dimensions are known (default 300).'},
    jobId: {type: 'string', description: 'Optional toolbox task ID; groups contact sheets and downloaded PureRef pack under the task output directory.'},
    outputDir: {type: 'string', description: 'Optional custom local directory for download_pack or contact sheets.'},
    packTitle: {type: 'string', maxLength: 140, description: 'download_pack: title printed on the overview contact sheet and manifest.'},
    items: {
      type: 'array',
      maxItems: 80,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'reviewed', 'reason'],
        properties: {
          id: {type: 'string', minLength: 2, maxLength: 160, description: 'Candidate id returned by search / reverse_image / multi_search.'},
          reviewed: {type: 'boolean', description: 'Must be true after visually inspecting the numbered contactSheet with read_image.'},
          reason: {type: 'string', minLength: 2, maxLength: 240, description: 'Concrete visible feature that makes this reference useful.'},
          category: {type: 'string', maxLength: 60, description: 'PureRef subfolder name, e.g. 01_整体形态 / 02_构造节点 / 03_材质氛围.'}
        }
      },
      description: 'download_pack: reviewed candidates to download at high resolution.'
    }
  }
};

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function normalizeUrl(url) {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('//')) return 'https:' + url;
  return url;
}

function safeSegment(text, fallback = '01_参考精选') {
  const s = String(text || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/\.+$/, '').slice(0, 48);
  return s || fallback;
}

function stableId(provider, rawKey) {
  const clean = String(rawKey || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (clean && clean.length <= 40) return `${provider}:${clean}`;
  return `${provider}:${createHash('sha1').update(String(rawKey)).digest('hex').slice(0, 14)}`;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000, fetchImpl = fetch, retries = 1) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {...options, signal: controller.signal});
      // Retry transient 5xx or 429 once after a short backoff
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/**
 * Generate progressively shorter fallback queries when a provider's strict AND search returns 0 hits.
 */
export function buildFallbackQueries(query, provider) {
  const clean = String(query || '').trim().replace(/\s+/g, ' ');
  if (!clean) return [];
  const out = [clean];
  const tokens = clean.split(/[\s,，、/|]+/).filter(Boolean);

  if (provider === 'huaban') {
    if (tokens.length >= 2) {
      out.push(tokens.slice(0, 2).join(' '));
      out.push(tokens[0]);
      if (tokens[1] && tokens[1].length >= 2) out.push(tokens[1]);
    }
  } else if (provider === 'artstation' || provider === 'filmgrab') {
    // Strip overly generic filler words that make strict search return 0
    const filler = new Set(['reference', 'references', 'professional', 'film', 'game', 'concept', 'art', 'design', 'style', 'material', 'texture', 'lighting', 'high', 'quality']);
    const core = tokens.filter((t) => !filler.has(t.toLowerCase()));
    if (core.length >= 2 && core.length < tokens.length) {
      out.push(core.slice(0, 3).join(' '));
    }
    if (tokens.length > 3) {
      out.push(tokens.slice(0, 3).join(' '));
    }
    if (core.length >= 2) {
      out.push(core.slice(0, 2).join(' '));
    } else if (tokens.length > 2) {
      out.push(tokens.slice(0, 2).join(' '));
    }
  } else if (provider === 'yandex') {
    if (tokens.length > 5) {
      out.push(tokens.slice(0, 4).join(' '));
    }
  }

  return [...new Set(out.map((s) => s.trim()).filter(Boolean))];
}

/**
 * Dedicated Playwright browser fallback runner (serialized externally by caller).
 * Runs inside the user's configured `.harness-browser-profile` Chrome context so Cloudflare,
 * Yandex SmartCaptcha, or TLS-fingerprinted APIs work with real browser sessions & cookies.
 */
export async function referenceBrowserOperation(page, a) {
  const ctx = page.context();
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  try {
    if (a.op === 'artstation_search') {
      await p.goto('https://www.artstation.com/', {waitUntil: 'domcontentloaded', timeout: 18000});
      await p.waitForTimeout(800);
      const url = `https://www.artstation.com/api/v2/search/projects.json?query=${encodeURIComponent(a.query)}&page=${a.page || 1}&per_page=${a.perPage || 24}&sorting=relevance`;
      const data = await p.evaluate(async (apiUrl) => {
        const res = await fetch(apiUrl, {headers: {Accept: 'application/json'}});
        const text = await res.text();
        return {status: res.status, text};
      }, url);
      if (data.status !== 200) throw Error(`ArtStation browser API HTTP ${data.status}`);
      return {json: JSON.parse(data.text), url};
    }

    if (a.op === 'yandex_text') {
      const url = `https://yandex.com/images/search?text=${encodeURIComponent(a.query)}&p=${Math.max(0, (a.page || 1) - 1)}`;
      await p.goto(url, {waitUntil: 'domcontentloaded', timeout: 18000});
      await p.waitForTimeout(1200);
      const html = await p.content();
      return {html, url: p.url()};
    }

    if (a.op === 'yandex_reverse_image') {
      await p.goto('https://yandex.com/images/', {waitUntil: 'domcontentloaded', timeout: 18000});
      await p.waitForTimeout(600);
      const upUrl = 'https://yandex.com/images/search?rpt=imageview&format=json&request=' +
        encodeURIComponent(JSON.stringify({blocks: [{block: 'b-page_type_search-by-image__link'}]}));
      const uploaded = await p.evaluate(async ({upUrl, base64, mime, filename}) => {
        const bin = atob(base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const form = new FormData();
        form.append('upfile', new Blob([bytes], {type: mime}), filename);
        const r = await fetch(upUrl, {method: 'POST', body: form});
        const text = await r.text();
        return {status: r.status, text};
      }, {upUrl, base64: a.base64, mime: a.mime, filename: a.filename});
      if (uploaded.status !== 200) throw Error(`Yandex browser upload HTTP ${uploaded.status}`);
      let upJson;
      try { upJson = JSON.parse(uploaded.text); } catch { throw Error('Yandex browser upload returned non-JSON (possible captcha)'); }
      const cbirId = upJson?.blocks?.[0]?.params?.cbirId;
      if (!cbirId) throw Error('Yandex browser CBIR did not return cbirId');
      const simUrl = `https://yandex.com/images/search?rpt=imageview&cbir_id=${encodeURIComponent(cbirId)}&cbir_page=similar`;
      await p.goto(simUrl, {waitUntil: 'domcontentloaded', timeout: 18000});
      await p.waitForTimeout(1200);
      const html = await p.content();
      return {cbirId, html, url: p.url()};
    }

    if (a.op === 'filmgrab_search') {
      const searchUrl = `https://film-grab.com/?s=${encodeURIComponent(a.query)}`;
      await p.goto(searchUrl, {waitUntil: 'domcontentloaded', timeout: 18000});
      await p.waitForTimeout(600);
      const searchHtml = await p.content();
      const postMatches = [...searchHtml.matchAll(/<a[^>]+href="(https:\/\/film-grab\.com\/20\d\d\/\d\d\/\d\d\/[^"]+)"[^>]*>/gi)];
      const postUrls = [...new Set(postMatches.map((m) => m[1]))].slice(0, 3);
      const pages = [];
      for (const movieUrl of postUrls) {
        try {
          await p.goto(movieUrl, {waitUntil: 'domcontentloaded', timeout: 15000});
          await p.waitForTimeout(400);
          pages.push({movieUrl, html: await p.content()});
        } catch {}
      }
      return {searchUrl, pages};
    }

    if (a.op === 'huaban_search') {
      const url = `https://api.huaban.com/search?q=${encodeURIComponent(a.query)}&page=${a.page || 1}&per_page=${a.perPage || 24}&type=pin`;
      await p.goto('https://huaban.com/', {waitUntil: 'domcontentloaded', timeout: 18000}).catch(() => {});
      await p.waitForTimeout(600);
      const data = await p.evaluate(async (apiUrl) => {
        const res = await fetch(apiUrl, {headers: {Accept: 'application/json'}});
        return {status: res.status, text: await res.text()};
      }, url);
      if (data.status !== 200) throw Error(`Huaban browser API HTTP ${data.status}`);
      return {json: JSON.parse(data.text), url};
    }

    throw Error(`Unknown reference browser operation: ${a.op}`);
  } finally {
    await p.close().catch(() => {});
  }
}

function isChallengeOrNetworkError(err) {
  const msg = String(err?.message || err || '');
  return /captcha|cloudflare|HTTP 403|HTTP 429|HTTP 503|fetch failed|ECONNRESET|ETIMEDOUT|aborted|timeout|non-JSON|did not return a cbirId/i.test(msg);
}

// ---------------- Yandex Images (CBIR reverse image + text) ----------------

export function parseYandexHtml(html, {mode = 'text', minWidth = 300} = {}) {
  if (!html || typeof html !== 'string') return {items: [], captcha: false};
  if (/SmartCaptcha|showcaptcha|captcha\.yandex/i.test(html) && !html.includes('data-state=')) {
    return {items: [], captcha: true};
  }
  const states = [...html.matchAll(/data-state="([^"]+)"/g)].map((m) => decodeHtmlEntities(m[1]));
  const items = [];
  const seen = new Set();

  function pushItem(raw) {
    const thumbUrl = normalizeUrl(raw.thumbUrl);
    const fullUrl = normalizeUrl(raw.fullUrl || raw.thumbUrl);
    if (!thumbUrl && !fullUrl) return;
    const key = fullUrl || thumbUrl;
    if (seen.has(key)) return;
    const w = Number(raw.width) || 0;
    const h = Number(raw.height) || 0;
    if (minWidth > 0 && w > 0 && w < minWidth) return;
    seen.add(key);
    items.push({
      id: stableId('yandex', raw.id || key),
      provider: 'yandex',
      title: String(raw.title || '').trim().slice(0, 140),
      sourceUrl: normalizeUrl(raw.sourceUrl || fullUrl),
      thumbUrl: thumbUrl || fullUrl,
      fullUrl: fullUrl || thumbUrl,
      width: w,
      height: h,
      referer: 'https://yandex.com/images/'
    });
  }

  for (const rawState of states) {
    let obj;
    try {
      obj = JSON.parse(rawState);
    } catch {
      continue;
    }
    const is = obj?.initialState;
    if (!is) continue;

    // 1. CBIR similar thumbs list (richest visual matches)
    // Note: Yandex cbirSimilar.thumbs only exposes preview-thumbnail width/height (typically 240-480px),
    // NOT the original image resolution. Keep real orig dimensions only when explicitly provided;
    // otherwise omit width/height so contact sheets don't mislabel 4K originals as "320x320" and
    // minWidth filtering doesn't drop valid vertical high-res matches.
    const thumbs = is.cbirSimilar?.thumbs;
    if (Array.isArray(thumbs)) {
      for (const t of thumbs) {
        let orig = '';
        if (typeof t.linkUrl === 'string') {
          const m = /[?&]img_url=([^&]+)/.exec(t.linkUrl);
          if (m) {
            try { orig = decodeURIComponent(m[1]); } catch {}
          }
        }
        const origW = Number(t.origWidth || t.originalSize?.width) || 0;
        const origH = Number(t.origHeight || t.originalSize?.height) || 0;
        const thumbW = Number(t.width) || 0;
        const thumbH = Number(t.height) || 0;
        // Skip only truly tiny icon thumbnails (<120px on both sides)
        if (!origW && thumbW > 0 && thumbH > 0 && Math.max(thumbW, thumbH) < 120) continue;
        pushItem({
          id: t.id || orig || t.imageUrl,
          title: t.title || '',
          thumbUrl: t.imageUrl,
          fullUrl: orig || t.imageUrl,
          sourceUrl: orig || (t.linkUrl ? 'https://yandex.com' + t.linkUrl : ''),
          width: origW,
          height: origH
        });
      }
    }

    // 2. Standard SERP entities (works for both text search and similar page)
    const entities = is.serpList?.items?.entities;
    if (entities && typeof entities === 'object') {
      for (const ent of Object.values(entities)) {
        const preview0 = Array.isArray(ent.viewerData?.preview) ? ent.viewerData.preview[0] : null;
        const thumbUrl = ent.thumb?.url || ent.image || preview0?.url || ent.origUrl || '';
        const fullUrl = ent.origUrl || ent.viewerData?.img_href || preview0?.url || thumbUrl;
        const pageUrl = ent.snippet?.url || ent.viewerData?.dups?.[0]?.url || fullUrl;
        pushItem({
          id: ent.id || ent.docid || fullUrl,
          title: ent.snippet?.title || ent.alt || '',
          thumbUrl,
          fullUrl,
          sourceUrl: pageUrl,
          width: ent.origWidth || ent.width || preview0?.w || 0,
          height: ent.origHeight || ent.height || preview0?.h || 0
        });
      }
    }
  }

  return {items, captcha: items.length === 0 && /SmartCaptcha|captcha/i.test(html), mode};
}

export async function searchYandexText(query, {page = 1, limit = 12, minWidth = 300, fetchImpl = fetch, callBrowser = null} = {}) {
  const candidates = buildFallbackQueries(query, 'yandex');
  let lastErr = null;
  let lastUrl = '';

  for (const q of candidates) {
    const url = `https://yandex.com/images/search?text=${encodeURIComponent(q)}&p=${Math.max(0, page - 1)}`;
    lastUrl = url;
    let html = null;
    let usedBrowser = false;

    try {
      const res = await fetchWithTimeout(url, {
        headers: {'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8'}
      }, 15000, fetchImpl, 1);
      if (!res.ok) throw Error(`Yandex text search HTTP ${res.status}`);
      html = await res.text();
      const parsed = parseYandexHtml(html, {mode: 'text', minWidth});
      if (parsed.captcha) throw Error('Yandex returned a captcha challenge');
      if (parsed.items.length > 0) {
        return {provider: 'yandex', mode: 'text', query: q, url, via: 'http', items: parsed.items.slice(0, limit), totalFound: parsed.items.length};
      }
    } catch (err) {
      lastErr = err;
      if (typeof callBrowser === 'function' && isChallengeOrNetworkError(err)) {
        try {
          const br = await callBrowser({op: 'yandex_text', query: q, page});
          usedBrowser = true;
          const parsed = parseYandexHtml(br?.html || '', {mode: 'text', minWidth});
          if (parsed.captcha) {
            throw Error('Yandex SmartCaptcha blocked even in dedicated browser; open dedicated browser to pass verification or switch provider');
          }
          if (parsed.items.length > 0) {
            return {provider: 'yandex', mode: 'text', query: q, url: br?.url || url, via: 'dedicated-browser', items: parsed.items.slice(0, limit), totalFound: parsed.items.length};
          }
        } catch (brErr) {
          lastErr = brErr;
        }
      }
      if (usedBrowser || !isChallengeOrNetworkError(err)) continue;
    }
  }

  if (lastErr) throw lastErr;
  return {provider: 'yandex', mode: 'text', query, url: lastUrl, via: 'http', items: [], totalFound: 0};
}

export async function searchYandexByImage(
  imagePath,
  {limit = 12, minWidth = 240, fetchImpl = fetch, prepareUpload = prepareUploadImage, callBrowser = null} = {}
) {
  // Always normalize & downscale large/extensionless images to compact JPEG (~60-200KB) so Yandex never rejects with HTTP 413.
  const prepared = await prepareUpload(imagePath, {maxSide: 900, maxBytes: 240 * 1024, quality: 82});
  const form = new FormData();
  form.append('upfile', new Blob([prepared.buffer], {type: prepared.mime}), prepared.filename);
  const upUrl = 'https://yandex.com/images/search?rpt=imageview&format=json&request=' +
    encodeURIComponent(JSON.stringify({blocks: [{block: 'b-page_type_search-by-image__link'}]}));

  try {
    const upRes = await fetchWithTimeout(upUrl, {
      method: 'POST',
      body: form,
      headers: {'User-Agent': USER_AGENT, Referer: 'https://yandex.com/images/'}
    }, 20000, fetchImpl, 1);
    if (!upRes.ok) throw Error(`Yandex image upload HTTP ${upRes.status}`);
    const upJson = await upRes.json();
    const cbirId = upJson?.blocks?.[0]?.params?.cbirId;
    if (!cbirId) throw Error('Yandex CBIR did not return a cbirId (possible captcha or unsupported image)');

    const simUrl = `https://yandex.com/images/search?rpt=imageview&cbir_id=${encodeURIComponent(cbirId)}&cbir_page=similar`;
    const simRes = await fetchWithTimeout(simUrl, {
      headers: {'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9'}
    }, 20000, fetchImpl, 1);
    if (!simRes.ok) throw Error(`Yandex similar page HTTP ${simRes.status}`);
    const html = await simRes.text();
    const parsed = parseYandexHtml(html, {mode: 'reverse_image', minWidth});
    if (parsed.captcha) throw Error('Yandex similar page returned captcha');
    return {
      provider: 'yandex',
      mode: 'reverse_image',
      cbirId,
      url: simUrl,
      via: 'http',
      uploadBytes: prepared.buffer.length,
      items: parsed.items.slice(0, limit),
      totalFound: parsed.items.length
    };
  } catch (err) {
    if (typeof callBrowser === 'function' && isChallengeOrNetworkError(err)) {
      const br = await callBrowser({
        op: 'yandex_reverse_image',
        base64: prepared.buffer.toString('base64'),
        mime: prepared.mime,
        filename: prepared.filename
      });
      const parsed = parseYandexHtml(br?.html || '', {mode: 'reverse_image', minWidth});
      if (parsed.captcha) {
        throw Error('Yandex SmartCaptcha blocked reverse_image even in dedicated browser; open dedicated browser to verify once or switch provider');
      }
      return {
        provider: 'yandex',
        mode: 'reverse_image',
        cbirId: br?.cbirId || '',
        url: br?.url || '',
        via: 'dedicated-browser',
        uploadBytes: prepared.buffer.length,
        items: parsed.items.slice(0, limit),
        totalFound: parsed.items.length
      };
    }
    throw err;
  }
}

// ---------------- Huaban (花瓣) ----------------

function normalizeHuabanPins(json, {limit, minWidth}) {
  const pins = Array.isArray(json?.pins) ? json.pins : [];
  const items = [];
  for (const p of pins) {
    const file = p?.file || {};
    const w = Number(file.width) || 0;
    const h = Number(file.height) || 0;
    if (minWidth > 0 && w > 0 && w < minWidth) continue;
    const fullUrl = normalizeUrl(file.url || (file.key ? `https://gd-hbimg.huaban.com/${file.key}` : ''));
    if (!fullUrl) continue;
    const thumbUrl = file.key ? `https://gd-hbimg.huaban.com/${file.key}_fw658` : fullUrl;
    items.push({
      id: stableId('huaban', p.pin_id || file.key || fullUrl),
      provider: 'huaban',
      title: String(p.raw_text || p.board?.title || '').trim().slice(0, 140),
      sourceUrl: p.pin_id ? `https://huaban.com/pins/${p.pin_id}` : fullUrl,
      thumbUrl,
      fullUrl,
      width: w,
      height: h,
      referer: 'https://huaban.com/'
    });
    if (items.length >= limit) break;
  }
  return items;
}

export async function searchHuaban(query, {page = 1, limit = 12, minWidth = 300, fetchImpl = fetch, callBrowser = null} = {}) {
  const perPage = Math.min(40, Math.max(limit * 2, 20));
  const queries = buildFallbackQueries(query, 'huaban');
  let lastErr = null;
  let lastUrl = '';

  for (const q of queries) {
    const url = `https://api.huaban.com/search?q=${encodeURIComponent(q)}&page=${page}&per_page=${perPage}&type=pin`;
    lastUrl = url;
    try {
      const res = await fetchWithTimeout(url, {
        headers: {'User-Agent': USER_AGENT, Accept: 'application/json', Referer: 'https://huaban.com/'}
      }, 15000, fetchImpl, 1);
      if (!res.ok) throw Error(`Huaban API HTTP ${res.status}`);
      const json = await res.json();
      const items = normalizeHuabanPins(json, {limit, minWidth});
      if (items.length > 0) {
        return {provider: 'huaban', mode: 'text', query: q, url, via: 'http', items, totalFound: Number(json?.pin_count) || items.length};
      }
    } catch (err) {
      lastErr = err;
      if (typeof callBrowser === 'function' && isChallengeOrNetworkError(err)) {
        try {
          const br = await callBrowser({op: 'huaban_search', query: q, page, perPage});
          const items = normalizeHuabanPins(br?.json, {limit, minWidth});
          if (items.length > 0) {
            return {provider: 'huaban', mode: 'text', query: q, url: br?.url || url, via: 'dedicated-browser', items, totalFound: Number(br?.json?.pin_count) || items.length};
          }
        } catch (brErr) {
          lastErr = brErr;
        }
      }
    }
  }

  if (lastErr) throw lastErr;
  return {provider: 'huaban', mode: 'text', query, url: lastUrl, via: 'http', items: [], totalFound: 0};
}

// ---------------- ArtStation ----------------

/**
 * Upgrade ArtStation square thumbnail URL to full `/large/` image URL.
 * Crucially, ArtStation covers with a 14-digit timestamp segment (`/.../20261102060309/smaller_square/...`)
 * return HTTP 403 if the timestamp is kept when switching to `/large/`, whereas stripping the timestamp
 * (`/.../large/...`) returns HTTP 200 high-resolution artwork.
 */
export function upgradeArtStationCoverUrl(url) {
  if (typeof url !== 'string') return '';
  return url
    .replace(/\/\d{14}\/(smaller_square|micro_square|small_square|medium_square|medium)\//, '/large/')
    .replace(/\/(smaller_square|micro_square|small_square|medium_square|medium)\//, '/large/');
}

function normalizeArtStationRows(json, {limit}) {
  const rows = Array.isArray(json?.data) ? json.data : [];
  const items = [];
  for (const r of rows) {
    if (r?.is_adult_content || r?.hide_as_adult) continue;
    const small = normalizeUrl(r.smaller_square_cover_url || r.cover?.small_square_url || '');
    if (!small) continue;
    const large = upgradeArtStationCoverUrl(small);
    items.push({
      id: stableId('artstation', r.hash_id || r.id || large),
      provider: 'artstation',
      title: String(r.title || '').trim().slice(0, 140),
      author: String(r.user?.full_name || r.user?.username || '').trim().slice(0, 80),
      sourceUrl: normalizeUrl(r.url || (r.hash_id ? `https://www.artstation.com/artwork/${r.hash_id}` : '')),
      thumbUrl: small,
      fullUrl: large,
      width: 0,
      height: 0,
      referer: 'https://www.artstation.com/'
    });
    if (items.length >= limit) break;
  }
  return items;
}

export async function searchArtStation(query, {page = 1, limit = 12, fetchImpl = fetch, callBrowser = null} = {}) {
  const perPage = Math.min(40, Math.max(limit * 2, 20));
  const queries = buildFallbackQueries(query, 'artstation');
  let lastErr = null;
  let lastUrl = '';

  for (const q of queries) {
    const url = `https://www.artstation.com/api/v2/search/projects.json?query=${encodeURIComponent(q)}&page=${page}&per_page=${perPage}&sorting=relevance`;
    lastUrl = url;
    try {
      const res = await fetchWithTimeout(url, {
        headers: {'User-Agent': USER_AGENT, Accept: 'application/json', Referer: 'https://www.artstation.com/search'}
      }, 15000, fetchImpl, 1);
      if (!res.ok) throw Error(`ArtStation API HTTP ${res.status}`);
      const json = await res.json();
      const items = normalizeArtStationRows(json, {limit});
      if (items.length > 0) {
        return {provider: 'artstation', mode: 'text', query: q, url, via: 'http', items, totalFound: Number(json?.total_count) || items.length};
      }
    } catch (err) {
      lastErr = err;
      if (typeof callBrowser === 'function' && isChallengeOrNetworkError(err)) {
        try {
          const br = await callBrowser({op: 'artstation_search', query: q, page, perPage});
          const items = normalizeArtStationRows(br?.json, {limit});
          if (items.length > 0) {
            return {provider: 'artstation', mode: 'text', query: q, url: br?.url || url, via: 'dedicated-browser', items, totalFound: Number(br?.json?.total_count) || items.length};
          }
          // If browser succeeded with 0 items for a long query, try the next shorter query
          lastErr = null;
        } catch (brErr) {
          lastErr = brErr;
        }
      }
    }
  }

  if (lastErr) throw lastErr;
  return {provider: 'artstation', mode: 'text', query, url: lastUrl, via: 'http', items: [], totalFound: 0};
}

// ---------------- Film-Grab (Cinema Stills & Lighting) ----------------

function parseFilmGrabMoviePage(movieUrl, mHtml, seen, perMovieCap, outItems, cap) {
  const titleMatch = /<title>([^<]+)<\/title>/i.exec(mHtml);
  const movieTitle = decodeHtmlEntities(titleMatch?.[1] || '')
    .replace(/&#8211;|&#8212;|&ndash;|&mdash;/gi, '–')
    .replace(/\s*[–—|-]\s*(?:\[?FILM\s*GRAB\]?).*$/i, '')
    .trim();
  const imgMatches = [...mHtml.matchAll(/https:\/\/film-grab\.com\/wp-content\/uploads\/photo-gallery\/(?:thumb\/)?([a-zA-Z0-9_%.-]+\.(?:jpg|jpeg|png|webp))/gi)];
  const movieImgs = [];
  for (const m of imgMatches) {
    const fileName = m[1];
    const fullUrl = `https://film-grab.com/wp-content/uploads/photo-gallery/${fileName}`;
    if (seen.has(fullUrl)) continue;
    seen.add(fullUrl);
    movieImgs.push(fullUrl);
  }
  const step = Math.max(1, Math.floor(movieImgs.length / perMovieCap));
  for (let i = 0; i < movieImgs.length; i += step) {
    const fullUrl = movieImgs[i];
    outItems.push({
      id: stableId('filmgrab', path.basename(fullUrl)),
      provider: 'filmgrab',
      title: movieTitle || path.basename(fullUrl),
      sourceUrl: movieUrl,
      thumbUrl: fullUrl,
      fullUrl,
      width: 0,
      height: 0,
      referer: movieUrl
    });
    if (outItems.length >= cap) break;
  }
}

export async function searchFilmGrab(query, {limit = 12, fetchImpl = fetch, callBrowser = null} = {}) {
  const queries = buildFallbackQueries(query, 'filmgrab');
  let lastErr = null;
  let lastUrl = '';

  for (const q of queries) {
    const searchUrl = `https://film-grab.com/?s=${encodeURIComponent(q)}`;
    lastUrl = searchUrl;
    const items = [];
    const seen = new Set();

    try {
      const res = await fetchWithTimeout(searchUrl, {headers: {'User-Agent': USER_AGENT}}, 15000, fetchImpl, 1);
      if (!res.ok) throw Error(`Film-Grab search HTTP ${res.status}`);
      const html = await res.text();
      const postMatches = [...html.matchAll(/<a[^>]+href="(https:\/\/film-grab\.com\/20\d\d\/\d\d\/\d\d\/[^"]+)"[^>]*>/gi)];
      const postUrls = [...new Set(postMatches.map((m) => m[1]))].slice(0, 3);
      const perMovieCap = Math.max(3, Math.ceil(limit / Math.max(1, postUrls.length)));

      // Fetch movie pages sequentially with a tiny gap to avoid WordPress HTTP 429 burst limits
      for (const movieUrl of postUrls) {
        try {
          const mRes = await fetchWithTimeout(movieUrl, {headers: {'User-Agent': USER_AGENT}}, 15000, fetchImpl, 1);
          if (!mRes.ok) continue;
          const mHtml = await mRes.text();
          parseFilmGrabMoviePage(movieUrl, mHtml, seen, perMovieCap, items, limit * 2);
        } catch {}
      }
      if (items.length > 0) {
        return {provider: 'filmgrab', mode: 'text', query: q, url: searchUrl, via: 'http', items: items.slice(0, limit), totalFound: items.length};
      }
    } catch (err) {
      lastErr = err;
      if (typeof callBrowser === 'function' && isChallengeOrNetworkError(err)) {
        try {
          const br = await callBrowser({op: 'filmgrab_search', query: q});
          const pages = Array.isArray(br?.pages) ? br.pages : [];
          const perMovieCap = Math.max(3, Math.ceil(limit / Math.max(1, pages.length)));
          for (const pg of pages) {
            parseFilmGrabMoviePage(pg.movieUrl, pg.html || '', seen, perMovieCap, items, limit * 2);
          }
          if (items.length > 0) {
            return {provider: 'filmgrab', mode: 'text', query: q, url: br?.searchUrl || searchUrl, via: 'dedicated-browser', items: items.slice(0, limit), totalFound: items.length};
          }
          lastErr = null;
        } catch (brErr) {
          lastErr = brErr;
        }
      }
    }
  }

  if (lastErr) throw lastErr;
  return {provider: 'filmgrab', mode: 'text', query, url: lastUrl, via: 'http', items: [], totalFound: 0};
}

// ---------------- Unified Multi-Source Reference Service ----------------

export function referenceSearchService({
  outputDir,
  resolvePath = (p) => p,
  fetchImpl = fetch,
  callBrowser = null,
  browserStatus = null,
  contactSheetBuilder = buildContactSheet,
  cropper = cropImageRegion,
  prepareUpload = prepareUploadImage,
  imageFetcher = fetchImageBuffer,
  uuid = () => randomUUID(),
  clock = Date.now
}) {
  // Remember observed candidates by id so download_pack only downloads genuinely searched/reviewed items.
  const observed = new Map();
  let browserTail = Promise.resolve();

  const serializedBrowser = typeof callBrowser === 'function'
    ? (opPayload) => {
        const next = browserTail.then(async () => {
          return callBrowser(opPayload);
        });
        browserTail = next.catch(() => {});
        return next;
      }
    : null;

  function targetDir(a) {
    if (a.outputDir && typeof a.outputDir === 'string' && a.outputDir.trim()) return resolvePath(a.outputDir.trim());
    return outputDir(a.jobId || 'ref-search-' + new Date(clock()).toISOString().slice(0, 10));
  }

  function rememberItems(items) {
    for (const item of items) {
      observed.set(item.id, item);
    }
  }

  async function runSingleSearch(provider, query, opts) {
    const shared = {...opts, fetchImpl, callBrowser: serializedBrowser};
    if (provider === 'yandex') return searchYandexText(query, shared);
    if (provider === 'huaban') return searchHuaban(query, shared);
    if (provider === 'artstation') return searchArtStation(query, shared);
    if (provider === 'filmgrab') return searchFilmGrab(query, shared);
    throw Error(`Unsupported reference provider: ${provider}`);
  }

  async function renderSheet(items, dir, prefix, title, subtitle) {
    if (!items.length) return {contactSheet: null, items: [], contactSheetError: null};
    await mkdir(dir, {recursive: true});
    const sheetPath = path.join(dir, `${prefix}-${uuid().slice(0, 8)}.jpg`);
    try {
      const built = await contactSheetBuilder(
        items.map((it) => ({
          id: it.id,
          imageUrl: it.thumbUrl || it.fullUrl,
          fallbackUrl: it.fullUrl,
          referer: it.referer,
          caption: `${it.provider}${it.width && it.height ? ` ${it.width}x${it.height}` : ' orig'}`
        })),
        sheetPath,
        {
          columns: items.length <= 6 ? 3 : 4,
          tileWidth: 360,
          tileHeight: 360,
          maxItems: items.length,
          title,
          subtitle,
          fetchImpl
        }
      );
      const indexById = new Map(built.entries.map((e) => [e.id, e.index]));
      const indexed = items
        .filter((it) => indexById.has(it.id))
        .map((it) => ({...it, index: indexById.get(it.id)}))
        .sort((a, b) => a.index - b.index);
      return {contactSheet: built.contactSheet, items: indexed, skippedCount: built.skipped.length, contactSheetError: null};
    } catch (e) {
      return {contactSheet: null, items: items.map((it, i) => ({...it, index: i + 1})), contactSheetError: String(e?.message || e)};
    }
  }

  async function execute(a) {
    if (!a || typeof a !== 'object') throw Error('Invalid reference_search request');
    const dir = targetDir(a);
    const limit = Math.min(24, Math.max(1, a.limit || 12));
    const minWidth = Number.isInteger(a.minWidth) ? a.minWidth : 300;

    if (a.action === 'crop_image') {
      if (!a.imagePath?.trim()) throw Error('imagePath required for crop_image');
      if (!a.crop) throw Error('crop {x,y,width,height} required for crop_image');
      const src = resolvePath(a.imagePath.trim());
      await stat(src);
      await mkdir(dir, {recursive: true});
      const out = path.join(dir, `crop-${uuid().slice(0, 8)}.jpg`);
      return await cropper(src, a.crop, out);
    }

    if (a.action === 'search') {
      if (!a.provider) throw Error('provider required for search');
      if (!a.query?.trim()) throw Error('query required for search');
      const res = await runSingleSearch(a.provider, a.query.trim(), {page: a.page || 1, limit, minWidth});
      rememberItems(res.items);
      const sheet = await renderSheet(
        res.items,
        dir,
        `sheet-${a.provider}`,
        `${a.provider.toUpperCase()} · ${res.query.slice(0, 60)}`,
        'Inspect with read_image, then pass selected #index -> id to download_pack'
      );
      return {
        provider: a.provider,
        query: res.query,
        originalQuery: a.query.trim(),
        via: res.via || 'http',
        page: a.page || 1,
        searchUrl: res.url,
        totalFound: res.totalFound,
        contactSheet: sheet.contactSheet,
        contactSheetError: sheet.contactSheetError,
        candidates: sheet.items.map(({index, id, provider, title, author, sourceUrl, fullUrl, width, height}) => ({
          index, id, provider, title, ...(author ? {author} : {}), sourceUrl, fullUrl, width, height
        }))
      };
    }

    if (a.action === 'reverse_image') {
      if (!a.imagePath?.trim()) throw Error('imagePath required for reverse_image');
      let imgPath = resolvePath(a.imagePath.trim());
      await stat(imgPath);
      let croppedInfo = null;
      if (a.crop) {
        await mkdir(dir, {recursive: true});
        const cropPath = path.join(dir, `reverse-crop-${uuid().slice(0, 8)}.jpg`);
        croppedInfo = await cropper(imgPath, a.crop, cropPath);
        imgPath = cropPath;
      }
      const res = await searchYandexByImage(imgPath, {
        limit,
        minWidth: Number.isInteger(a.minWidth) ? a.minWidth : 240,
        fetchImpl,
        prepareUpload,
        callBrowser: serializedBrowser
      });
      rememberItems(res.items);
      const sheet = await renderSheet(
        res.items,
        dir,
        'sheet-yandex-cbir',
        `YANDEX REVERSE IMAGE${a.crop ? ' (CROPPED DETAIL)' : ''}`,
        'Visual similarity search · inspect with read_image, pass selected id to download_pack'
      );
      return {
        provider: 'yandex',
        mode: 'reverse_image',
        via: res.via || 'http',
        cbirId: res.cbirId,
        searchUrl: res.url,
        croppedImage: croppedInfo,
        uploadBytes: res.uploadBytes,
        totalFound: res.totalFound,
        contactSheet: sheet.contactSheet,
        contactSheetError: sheet.contactSheetError,
        candidates: sheet.items.map(({index, id, provider, title, sourceUrl, fullUrl, width, height}) => ({
          index, id, provider, title, sourceUrl, fullUrl, width, height
        }))
      };
    }

    if (a.action === 'multi_search') {
      const hasImage = !!a.imagePath?.trim();
      const hasText = !!a.query?.trim() || (a.queriesByProvider && Object.keys(a.queriesByProvider).length > 0);
      if (!hasImage && !hasText) throw Error('multi_search requires query, queriesByProvider, or imagePath');
      const providers = Array.isArray(a.providers) && a.providers.length
        ? [...new Set(a.providers)]
        : hasImage
          ? ['yandex', 'artstation', 'huaban']
          : ['huaban', 'yandex', 'artstation'];
      const perSourceLimit = Math.max(4, Math.ceil(limit / providers.length) + 2);
      const tasks = [];
      const errors = [];
      let croppedInfo = null;
      let resolvedImg = hasImage ? resolvePath(a.imagePath.trim()) : null;
      if (resolvedImg) {
        await stat(resolvedImg);
        if (a.crop) {
          await mkdir(dir, {recursive: true});
          const cropPath = path.join(dir, `multi-crop-${uuid().slice(0, 8)}.jpg`);
          croppedInfo = await cropper(resolvedImg, a.crop, cropPath);
          resolvedImg = cropPath;
        }
      }

      for (const p of providers) {
        if (p === 'yandex' && resolvedImg) {
          tasks.push(
            searchYandexByImage(resolvedImg, {
              limit: perSourceLimit,
              minWidth: 240,
              fetchImpl,
              prepareUpload,
              callBrowser: serializedBrowser
            }).catch((e) => { errors.push({provider: 'yandex(reverse_image)', error: String(e?.message || e)}); return null; })
          );
        }
        const q = (a.queriesByProvider && a.queriesByProvider[p]) || a.query || '';
        if (q.trim() && !(p === 'yandex' && resolvedImg && !a.queriesByProvider?.yandex)) {
          tasks.push(
            runSingleSearch(p, q.trim(), {page: a.page || 1, limit: perSourceLimit, minWidth})
              .catch((e) => { errors.push({provider: p, error: String(e?.message || e)}); return null; })
          );
        }
      }

      const results = (await Promise.all(tasks)).filter(Boolean);
      const providerSummary = results.map((r) => ({
        provider: r.provider,
        mode: r.mode,
        via: r.via || 'http',
        query: r.query || undefined,
        returned: r.items.length
      }));
      // Interleave candidates across sources so every provider gets representation on the contact sheet
      const interleaved = [];
      const seenUrl = new Set();
      let round = 0;
      while (interleaved.length < limit) {
        let progressed = false;
        for (const r of results) {
          if (round < r.items.length) {
            const it = r.items[round];
            if (!seenUrl.has(it.fullUrl)) {
              seenUrl.add(it.fullUrl);
              interleaved.push(it);
            }
            progressed = true;
            if (interleaved.length >= limit) break;
          }
        }
        if (!progressed) break;
        round++;
      }

      rememberItems(interleaved);
      const sheet = await renderSheet(
        interleaved,
        dir,
        'sheet-multi',
        `MULTI-SOURCE (${providers.join(' + ')})`,
        (a.query || 'Visual + Text Reference Aggregation').slice(0, 80)
      );
      return {
        providers,
        providerSummary,
        croppedImage: croppedInfo,
        errors,
        contactSheet: sheet.contactSheet,
        contactSheetError: sheet.contactSheetError,
        candidates: sheet.items.map(({index, id, provider, title, author, sourceUrl, fullUrl, width, height}) => ({
          index, id, provider, title, ...(author ? {author} : {}), sourceUrl, fullUrl, width, height
        }))
      };
    }

    if (a.action === 'download_pack') {
      if (!Array.isArray(a.items) || !a.items.length) throw Error('download_pack requires at least 1 reviewed item');
      for (const it of a.items) {
        if (it.reviewed !== true || !it.reason?.trim()) throw Error('Every item must have reviewed:true and a concrete visual reason');
        if (!observed.has(it.id)) throw Error(`Unknown or unsearched candidate id: ${it.id}. Search first and review its contactSheet.`);
      }
      const packRoot = path.join(dir, 'PureRef参考包');
      await mkdir(packRoot, {recursive: true});

      const saved = [];
      const failed = [];
      const sheetTiles = [];
      const byCategory = {};

      // Download concurrently (6 workers) so 40-50 images finish well within tool timeout
      const downloaded = new Array(a.items.length);
      let cursor = 0;
      const workerCount = Math.min(6, a.items.length);
      async function downloadWorker() {
        while (cursor < a.items.length) {
          const idx = cursor++;
          const req = a.items[idx];
          const cand = observed.get(req.id);
          const urls = [...new Set([cand.fullUrl, cand.thumbUrl].filter((u) => typeof u === 'string' && u.startsWith('http')))];
          let got = null;
          let lastErr = 'No URL';
          for (const u of urls) {
            try {
              const {buffer, contentType} = await imageFetcher(u, {referer: cand.referer, timeoutMs: 12000, fetchImpl});
              got = {buffer, contentType, url: u};
              break;
            } catch (e) {
              lastErr = String(e?.message || e);
            }
          }
          downloaded[idx] = got ? {ok: true, req, cand, ...got} : {ok: false, cand, error: lastErr};
        }
      }
      await Promise.all(Array.from({length: workerCount}, () => downloadWorker()));

      for (const r of downloaded) {
        if (!r?.ok) {
          if (r?.cand) failed.push({id: r.cand.id, provider: r.cand.provider, error: r.error});
          continue;
        }
        const {req, cand, buffer, contentType, url: u} = r;
        const cat = safeSegment(req.category, '01_参考精选');
        const catDir = path.join(packRoot, cat);
        await mkdir(catDir, {recursive: true});
        const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
        const seq = String(saved.length + 1).padStart(2, '0');
        const shortId = cand.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
        const file = path.join(catDir, `${seq}_${shortId}.${ext}`);
        await writeFile(file, buffer);
        saved.push({
          seq: saved.length + 1,
          id: cand.id,
          provider: cand.provider,
          category: cat,
          reason: req.reason.trim(),
          title: cand.title || '',
          sourceUrl: cand.sourceUrl,
          imageUrl: u,
          file
        });
        byCategory[cat] = (byCategory[cat] || 0) + 1;
        sheetTiles.push({id: cand.id, buffer, caption: `${cat.slice(0, 12)}·${cand.provider}`});
      }

      if (!saved.length) throw Error(`Failed to download any reference image (${failed.map((f) => f.error).slice(0, 3).join('; ')})`);

      let overviewSheet = null;
      if (typeof contactSheetBuilder === 'function') {
        const built = await contactSheetBuilder(sheetTiles, path.join(packRoot, '00_总览联系表.jpg'), {
          columns: Math.min(5, Math.max(2, Math.ceil(Math.sqrt(sheetTiles.length)))),
          tileWidth: 320,
          tileHeight: 320,
          maxItems: 35,
          title: a.packTitle?.trim() || `多源参考精选 (${saved.length}张)`,
          subtitle: Object.entries(byCategory).map(([k, v]) => `${k}:${v}`).join(' · ')
        }).catch(() => null);
        overviewSheet = built?.contactSheet || null;
      }

      const manifestPath = path.join(packRoot, 'sources.json');
      await writeFile(manifestPath, JSON.stringify({
        title: a.packTitle?.trim() || '多源参考精选',
        createdAt: new Date(clock()).toISOString(),
        savedCount: saved.length,
        failedCount: failed.length,
        byCategory,
        items: saved
      }, null, 2), 'utf8');

      return {
        packDir: packRoot,
        overviewSheet,
        manifestPath,
        savedCount: saved.length,
        failedCount: failed.length,
        byCategory,
        failed,
        files: [overviewSheet, ...saved.map((s) => s.file)].filter(Boolean)
      };
    }

    throw Error(`Unknown reference_search action: ${a.action}`);
  }

  return {execute, observedCount: () => observed.size};
}
