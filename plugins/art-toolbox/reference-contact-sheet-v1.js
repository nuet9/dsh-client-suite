import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const DEFAULT_PYTHON = '__DSH_SUITE_ART_TOOLBOX_PYTHON_EXECUTABLE__';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

let sharpPromise = null;
async function loadSharp() {
  if (!sharpPromise) {
    sharpPromise = import('sharp')
      .then((m) => m.default || m)
      .catch(() => null);
  }
  return sharpPromise;
}

export function upgradePinterestThumbUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('http')) return url;
  // Prefer 474x for crisp fast review contact sheets; fall back to original if different host
  return url.replace(/(https:\/\/i\.pinimg\.com\/)(?:236x|170x|75x75_RS)\//i, '$1474x/');
}

export function upgradePinterestOriginalUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('http')) return url;
  return url.replace(/(https:\/\/i\.pinimg\.com\/)(?:236x|474x|564x|736x|170x)\//i, '$1736x/');
}

export function escapeSvgText(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function fetchImageBuffer(url, {referer, timeoutMs = 15000, retries = 1, fetchImpl = fetch} = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {'User-Agent': USER_AGENT, Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'};
      if (referer) headers.Referer = referer;
      const res = await fetchImpl(url, {headers, signal: controller.signal, redirect: 'follow'});
      if (!res.ok) {
        const err = Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct && !ct.includes('image') && !ct.includes('octet-stream')) throw Error(`Unexpected content-type: ${ct}`);
      const arr = await res.arrayBuffer();
      const buf = Buffer.from(arr);
      if (buf.length < 256 || buf.length > 25 * 1024 * 1024) throw Error(`Invalid image byte length: ${buf.length}`);
      return {buffer: buf, contentType: ct};
    } catch (err) {
      lastError = err;
      // Don't retry definitive 4xx client errors (403/404/410)
      if (err?.status && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) break;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

async function fetchBatchConcurrently(items, concurrency, worker) {
  const out = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      try {
        out[idx] = await worker(items[idx], idx);
      } catch (err) {
        out[idx] = {error: String(err?.message || err)};
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, items.length)}, () => next()));
  return out;
}

function makeBadgeSvg(index, width, footerText) {
  const num = `#${index}`;
  const badgeW = index >= 10 ? 64 : 52;
  const label = escapeSvgText(String(footerText || '').slice(0, 38));
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="34">` +
      `<rect x="0" y="0" width="${badgeW}" height="34" rx="6" fill="#dc2626"/>` +
      `<text x="${badgeW / 2}" y="24" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="20" font-weight="700" fill="#ffffff">${num}</text>` +
      (label
        ? `<rect x="${badgeW + 6}" y="4" width="${Math.max(40, width - badgeW - 10)}" height="26" rx="4" fill="rgba(15,23,42,0.78)"/>` +
          `<text x="${badgeW + 14}" y="22" font-family="Segoe UI, Microsoft YaHei, Arial, sans-serif" font-size="13" fill="#f8fafc">${label}</text>`
        : '') +
      `</svg>`
  );
}

function makeHeaderSvg(totalWidth, title, subtitle) {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="52">` +
      `<rect x="0" y="0" width="${totalWidth}" height="52" fill="#0f172a"/>` +
      `<text x="18" y="24" font-family="Segoe UI, Microsoft YaHei, Arial, sans-serif" font-size="18" font-weight="700" fill="#f8fafc">${escapeSvgText(title)}</text>` +
      `<text x="18" y="43" font-family="Segoe UI, Microsoft YaHei, Arial, sans-serif" font-size="12" fill="#94a3b8">${escapeSvgText(subtitle)}</text>` +
      `</svg>`
  );
}

async function renderWithSharp(sharp, tiles, outPath, {columns, tileWidth, tileHeight, padding, title, subtitle}) {
  const rows = Math.max(1, Math.ceil(tiles.length / columns));
  const headerH = title ? 52 : 0;
  const width = columns * tileWidth + (columns + 1) * padding;
  const height = headerH + rows * tileHeight + (rows + 1) * padding;
  const composites = [];
  if (title) composites.push({input: makeHeaderSvg(width, title, subtitle || ''), left: 0, top: 0});

  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const col = i % columns;
    const row = Math.floor(i / columns);
    const left = padding + col * (tileWidth + padding);
    const top = headerH + padding + row * (tileHeight + padding);
    try {
      const resized = await sharp(t.buffer, {failOn: 'none', limitInputPixels: 80_000_000, animated: false})
        .rotate()
        .resize(tileWidth, tileHeight, {fit: 'contain', background: {r: 22, g: 26, b: 34, alpha: 1}})
        .jpeg({quality: 84})
        .toBuffer();
      composites.push({input: resized, left, top});
    } catch {
      const fallback = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${tileWidth}" height="${tileHeight}">` +
          `<rect width="100%" height="100%" fill="#1e293b"/>` +
          `<text x="${tileWidth / 2}" y="${tileHeight / 2}" text-anchor="middle" font-family="Arial" font-size="16" fill="#94a3b8">Decode failed</text>` +
          `</svg>`
      );
      composites.push({input: fallback, left, top});
    }
    composites.push({input: makeBadgeSvg(t.index, tileWidth - 12, t.caption || ''), left: left + 6, top: top + 6});
  }

  const outBuf = await sharp({create: {width, height, channels: 3, background: {r: 15, g: 23, b: 42}}})
    .composite(composites)
    .jpeg({quality: 86, mozjpeg: true})
    .toBuffer();
  await mkdir(path.dirname(outPath), {recursive: true});
  await writeFile(outPath + '.tmp', outBuf);
  await rename(outPath + '.tmp', outPath);
  return {width, height, renderer: 'sharp'};
}

async function renderWithPillow(tiles, outPath, {columns, tileWidth, tileHeight, padding, title, subtitle, pythonPath = DEFAULT_PYTHON}) {
  const dir = path.dirname(outPath);
  await mkdir(dir, {recursive: true});
  const payload = {
    outPath,
    columns,
    tileWidth,
    tileHeight,
    padding,
    title: title || '',
    subtitle: subtitle || '',
    tiles: tiles.map((t) => ({
      index: t.index,
      caption: String(t.caption || '').slice(0, 38),
      dataBase64: t.buffer.toString('base64')
    }))
  };
  const pyCode = [
    'import base64, io, json, math, os, sys',
    'from PIL import Image, ImageDraw, ImageFont, ImageOps',
    'cfg = json.loads(sys.stdin.read())',
    'tiles = cfg["tiles"]',
    'cols = max(1, int(cfg["columns"]))',
    'tw, th, pad = int(cfg["tileWidth"]), int(cfg["tileHeight"]), int(cfg["padding"])',
    'title, subtitle = cfg.get("title", ""), cfg.get("subtitle", "")',
    'header_h = 52 if title else 0',
    'rows = max(1, math.ceil(len(tiles) / cols))',
    'W = cols * tw + (cols + 1) * pad',
    'H = header_h + rows * th + (rows + 1) * pad',
    'canvas = Image.new("RGB", (W, H), (15, 23, 42))',
    'draw = ImageDraw.Draw(canvas)',
    'def load_font(size):',
    '  for p in ("C:/Windows/Fonts/msyhbd.ttc", "C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/arialbd.ttf", "C:/Windows/Fonts/arial.ttf"):',
    '    if os.path.exists(p):',
    '      try: return ImageFont.truetype(p, size)',
    '      except Exception: pass',
    '  return ImageFont.load_default()',
    'f_title, f_sub, f_num, f_cap = load_font(18), load_font(12), load_font(20), load_font(12)',
    'if title:',
    '  draw.text((18, 6), title, fill=(248, 250, 252), font=f_title)',
    '  if subtitle: draw.text((18, 30), subtitle, fill=(148, 163, 184), font=f_sub)',
    'for i, t in enumerate(tiles):',
    '  col, row = i % cols, i // cols',
    '  left = pad + col * (tw + pad)',
    '  top = header_h + pad + row * (th + pad)',
    '  draw.rectangle((left, top, left + tw, top + th), fill=(22, 26, 34))',
    '  try:',
    '    im = Image.open(io.BytesIO(base64.b64decode(t["dataBase64"])))',
    '    im = ImageOps.exif_transpose(im).convert("RGB")',
    '    im.thumbnail((tw, th), Image.Resampling.LANCZOS)',
    '    ox = left + (tw - im.width) // 2',
    '    oy = top + (th - im.height) // 2',
    '    canvas.paste(im, (ox, oy))',
    '  except Exception:',
    '    draw.text((left + 16, top + th // 2 - 8), "Decode failed", fill=(148, 163, 184), font=f_sub)',
    '  idx = int(t["index"])',
    '  bw = 62 if idx >= 10 else 50',
    '  draw.rounded_rectangle((left + 6, top + 6, left + 6 + bw, top + 38), radius=6, fill=(220, 38, 38))',
    '  draw.text((left + 14, top + 10), f"#{idx}", fill=(255, 255, 255), font=f_num)',
    '  cap = t.get("caption", "")',
    '  if cap:',
    '    draw.rounded_rectangle((left + 10 + bw, top + 9, left + tw - 6, top + 35), radius=4, fill=(15, 23, 42))',
    '    draw.text((left + 16 + bw, top + 14), cap, fill=(248, 250, 252), font=f_cap)',
    'tmp = cfg["outPath"] + ".tmp"',
    'canvas.save(tmp, "JPEG", quality=86, optimize=True)',
    'os.replace(tmp, cfg["outPath"])',
    'print(json.dumps({"width": W, "height": H, "renderer": "pillow"}))'
  ].join('\n');

  const child = execFileAsync(pythonPath, ['-c', pyCode], {
    maxBuffer: 2 * 1024 * 1024,
    timeout: 25000,
    env: {...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1'}
  });
  child.child.stdin.write(JSON.stringify(payload), 'utf8');
  child.child.stdin.end();
  const {stdout} = await child;
  return JSON.parse(stdout.trim());
}

/**
 * Build a numbered contact sheet from candidate items ({id, imageUrl, fallbackUrl?, caption?, buffer?, filePath?, referer?}).
 * Returns {contactSheet, entries:[{index, id, ...}], width, height, renderer, skipped}.
 */
export async function buildContactSheet(items, outPath, options = {}) {
  const {
    columns = 4,
    tileWidth = 360,
    tileHeight = 360,
    padding = 12,
    maxItems = 12,
    title = '',
    subtitle = '',
    concurrency = 6,
    timeoutMs = 8000,
    fetchImpl = fetch,
    pythonPath = DEFAULT_PYTHON
  } = options;

  const selected = (items || []).slice(0, maxItems);
  const fetched = await fetchBatchConcurrently(selected, concurrency, async (item) => {
    if (item.buffer && Buffer.isBuffer(item.buffer)) return {item, buffer: item.buffer};
    if (item.filePath) {
      const buffer = await readFile(item.filePath);
      return {item, buffer};
    }
    const urls = [item.imageUrl, item.fallbackUrl].filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
    let lastErr = 'No image URL';
    for (const u of urls) {
      try {
        const res = await fetchImageBuffer(u, {referer: item.referer, timeoutMs, fetchImpl});
        return {item, buffer: res.buffer};
      } catch (err) {
        lastErr = String(err?.message || err);
      }
    }
    return {error: lastErr, item};
  });

  const tiles = [];
  const entries = [];
  const skipped = [];
  for (const r of fetched) {
    if (!r || r.error || !r.buffer) {
      skipped.push({id: r?.item?.id, error: r?.error || 'fetch failed'});
      continue;
    }
    const index = tiles.length + 1;
    tiles.push({index, buffer: r.buffer, caption: r.item.caption || ''});
    entries.push({index, ...r.item, buffer: undefined});
  }
  if (!tiles.length) return {contactSheet: null, entries: [], skipped, width: 0, height: 0, renderer: 'none'};

  const renderOpts = {columns: Math.min(columns, tiles.length), tileWidth, tileHeight, padding, title, subtitle, pythonPath};
  const sharp = await loadSharp();
  const meta = sharp
    ? await renderWithSharp(sharp, tiles, outPath, renderOpts)
    : await renderWithPillow(tiles, outPath, renderOpts);
  return {contactSheet: outPath, entries, skipped, ...meta};
}

/**
 * Crop a normalized region {x, y, width, height} (0..1) from a local image for focused reverse image search.
 */
export async function cropImageRegion(sourcePath, crop, outPath, {pythonPath = DEFAULT_PYTHON} = {}) {
  const {x, y, width, height} = crop || {};
  for (const [k, v] of [['x', x], ['y', y], ['width', width], ['height', height]]) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw Error(`Invalid crop.${k}`);
  }
  if (x < 0 || y < 0 || width <= 0.02 || height <= 0.02 || x + width > 1.001 || y + height > 1.001) {
    throw Error('crop coordinates must be normalized in [0, 1] with width/height > 0.02 and x+width<=1, y+height<=1');
  }
  await mkdir(path.dirname(outPath), {recursive: true});
  const sharp = await loadSharp();
  if (sharp) {
    const img = sharp(sourcePath, {failOn: 'none', limitInputPixels: 80_000_000}).rotate();
    const meta = await img.metadata();
    if (!meta.width || !meta.height) throw Error('Unable to read image dimensions');
    const left = Math.max(0, Math.min(meta.width - 1, Math.round(x * meta.width)));
    const top = Math.max(0, Math.min(meta.height - 1, Math.round(y * meta.height)));
    const w = Math.max(16, Math.min(meta.width - left, Math.round(width * meta.width)));
    const h = Math.max(16, Math.min(meta.height - top, Math.round(height * meta.height)));
    const buf = await img.extract({left, top, width: w, height: h}).jpeg({quality: 92}).toBuffer();
    await writeFile(outPath + '.tmp', buf);
    await rename(outPath + '.tmp', outPath);
    return {path: outPath, width: w, height: h, sourceWidth: meta.width, sourceHeight: meta.height};
  }
  const pyCode = [
    'import json, os, sys',
    'from PIL import Image, ImageOps',
    'src, dst, x, y, w, h = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), float(sys.argv[6])',
    'im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")',
    'sw, sh = im.size',
    'left = max(0, min(sw - 1, round(x * sw)))',
    'top = max(0, min(sh - 1, round(y * sh)))',
    'right = max(left + 16, min(sw, round((x + w) * sw)))',
    'bottom = max(top + 16, min(sh, round((y + h) * sh)))',
    'cropped = im.crop((left, top, right, bottom))',
    'tmp = dst + ".tmp"',
    'cropped.save(tmp, "JPEG", quality=92)',
    'os.replace(tmp, dst)',
    'print(json.dumps({"path": dst, "width": cropped.width, "height": cropped.height, "sourceWidth": sw, "sourceHeight": sh}))'
  ].join('\n');
  const {stdout} = await execFileAsync(pythonPath, ['-c', pyCode, sourcePath, outPath, String(x), String(y), String(width), String(height)], {
    timeout: 15000,
    env: {...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1'}
  });
  return JSON.parse(stdout.trim());
}

/**
 * Prepare a local image for reverse-image upload (e.g. Yandex CBIR):
 * converts any format (including extensionless WEBP/PNG attachments) into a compact RGB JPEG
 * bounded by maxSide (default 900px) and maxBytes (default 240 KiB) so uploads never hit HTTP 413.
 */
export async function prepareUploadImage(sourcePath, {maxSide = 900, maxBytes = 240 * 1024, quality = 82, pythonPath = DEFAULT_PYTHON} = {}) {
  const sharp = await loadSharp();
  if (sharp) {
    let side = maxSide;
    let q = quality;
    for (let i = 0; i < 4; i++) {
      const buf = await sharp(sourcePath, {failOn: 'none', limitInputPixels: 80_000_000})
        .rotate()
        .resize(side, side, {fit: 'inside', withoutEnlargement: true})
        .jpeg({quality: q, mozjpeg: true})
        .toBuffer();
      if (buf.length <= maxBytes || i === 3) {
        return {buffer: buf, mime: 'image/jpeg', filename: 'query.jpg', resized: true};
      }
      side = Math.max(480, Math.round(side * 0.78));
      q = Math.max(60, q - 8);
    }
  }
  const pyCode = [
    'import base64, io, json, sys',
    'from PIL import Image, ImageOps',
    'src, max_side, max_bytes, q = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])',
    'im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")',
    'side = max_side',
    'out = b""',
    'for _ in range(4):',
    '  copy = im.copy()',
    '  copy.thumbnail((side, side), Image.Resampling.LANCZOS)',
    '  buf = io.BytesIO()',
    '  copy.save(buf, "JPEG", quality=q, optimize=True)',
    '  out = buf.getvalue()',
    '  if len(out) <= max_bytes: break',
    '  side = max(480, int(side * 0.78))',
    '  q = max(60, q - 8)',
    'print(json.dumps({"base64": base64.b64encode(out).decode("ascii"), "bytes": len(out)}))'
  ].join('\n');
  try {
    const {stdout} = await execFileAsync(pythonPath, ['-c', pyCode, sourcePath, String(maxSide), String(maxBytes), String(quality)], {
      maxBuffer: 2 * 1024 * 1024,
      timeout: 15000,
      env: {...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1'}
    });
    const parsed = JSON.parse(stdout.trim());
    return {buffer: Buffer.from(parsed.base64, 'base64'), mime: 'image/jpeg', filename: 'query.jpg', resized: true};
  } catch {
    // Fallback to raw bytes with real magic-byte MIME detection if neither sharp nor Pillow is available
    const bytes = await readFile(sourcePath);
    let mime = 'image/jpeg';
    let ext = 'jpg';
    if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      mime = 'image/png'; ext = 'png';
    } else if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
      mime = 'image/webp'; ext = 'webp';
    }
    return {buffer: bytes, mime, filename: `query.${ext}`, resized: false};
  }
}
