// 휴대폰 안 저장소, 메모 형식, 구글 타임라인 읽기, 백업 파일(ZIP). 여기서 네트워크로 보내는 것은 없다(드라이브 백업은 sync.js).

/* ---------- 저장소 ---------- */
const wrap = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
let dbp;
function open() {
  return dbp || (dbp = new Promise((ok, no) => {
    const r = indexedDB.open('trip-map', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('trips', { keyPath: 'id' });
      d.createObjectStore('photos', { keyPath: 'id' }).createIndex('trip', 'trip');
      d.createObjectStore('kv');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  }));
}
async function tx(stores, mode, fn) {
  const t = (await open()).transaction(stores, mode);
  const done = new Promise((ok, no) => { t.oncomplete = ok; t.onabort = t.onerror = () => no(t.error || new Error('저장하지 못했습니다.')); });
  const out = await fn(t);
  await done;
  return out;
}
export const db = {
  trips: () => tx(['trips'], 'readonly', t => wrap(t.objectStore('trips').getAll())),
  putTrip: v => tx(['trips'], 'readwrite', t => wrap(t.objectStore('trips').put(v))),
  photos: id => tx(['photos'], 'readonly', t => wrap(t.objectStore('photos').index('trip').getAll(id))),
  photoIds: id => tx(['photos'], 'readonly', t => wrap(t.objectStore('photos').index('trip').getAllKeys(id))),
  putPhoto: v => tx(['photos'], 'readwrite', t => wrap(t.objectStore('photos').put(v))),
  delPhoto: id => tx(['photos'], 'readwrite', t => wrap(t.objectStore('photos').delete(id))),
  async delTrip(id) {
    await tx(['trips', 'photos'], 'readwrite', async t => {
      const keys = await wrap(t.objectStore('photos').index('trip').getAllKeys(id));
      for (const k of keys) t.objectStore('photos').delete(k);
      t.objectStore('trips').delete(id);
    });
  },
  get: k => tx(['kv'], 'readonly', t => wrap(t.objectStore('kv').get(k))),
  set: (k, v) => tx(['kv'], 'readwrite', t => wrap(t.objectStore('kv').put(v, k))),
};

/* ---------- 위치 찾기 ---------- */
export const inKorea = p => p[0] > 32.5 && p[0] < 39 && p[1] > 124 && p[1] < 132.2;

function findPlace(name) {
  const P = window.PLACES, base = (name || '').normalize('NFC').trim();
  if (!base) return {};
  const tries = [base, base.replace(/\s+/g, ''), base.split(/[\s_,(·]/)[0]];
  for (const t of [...tries]) if (/.{2,}[시군구]$/.test(t)) tries.push(t.slice(0, -1));
  for (const t of tries) {
    if (P[t]) return { pos: P[t] };
    if (window.AMBIGUOUS[t]) return { choices: window.AMBIGUOUS[t] };
  }
  const hit = Object.keys(P).filter(k => base.includes(k)).sort((a, b) => b.length - a.length)[0];
  return hit ? { pos: P[hit] } : {};
}
export function parseLatLng(s) {
  const m = typeof s === 'string' && s.match(/(-?\d+(?:\.\d+)?)\s*°?\s*,\s*(-?\d+(?:\.\d+)?)/);
  return m ? [+m[1], +m[2]] : null;
}
export function locate(posText, place) {
  const p = parseLatLng(posText);
  if (p) return inKorea(p) ? { pos: p } : {};
  return findPlace(posText || place);
}

/* ---------- 메모: PC 앱의 memo.md와 같은 형식 ---------- */
const one = v => String(v || '').replace(/\s+/g, ' ').trim();
export const dateText = t => t.start + (t.end && t.end !== t.start ? ` ~ ${t.end}` : '');
export const NAMES_FILE = '여행지도_장소이름.json';
export const folderName = t => `${t.start.slice(0, 7)}_${t.place}`;
export const writeMemo = (t, cover) => `날짜: ${dateText(t)}\n한줄: ${one(t.line)}\n대표사진: ${cover || ''}\n위치: ${one(t.pos)}\n\n${(t.note || '').trim()}\n`;

const KEYS = { '날짜': 'date', '한줄': 'line', '대표사진': 'cover', '위치': 'pos' };
export function readMemo(text) {
  const out = {}, body = [];
  let head = true, seen = false;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const s = raw.trim();
    if (head) {
      if (s === '---') continue;
      if (s === '') { if (seen) head = false; continue; }
      const m = s.match(/^([^:：]{1,12})[:：]\s*(.*)$/), k = m && KEYS[m[1].replace(/\s/g, '')];
      if (k) { seen = true; out[k] = m[2]; continue; }
      head = false;
    }
    body.push(raw);
  }
  out.note = body.join('\n').trim();
  return out;
}

/* ---------- 구글 타임라인 ---------- */
// timeline.json의 내용에서 쓸 수 있는 이동 기록을 꺼낸다. 깨졌으면 null
export function readDays(text) {
  try {
    const { days } = JSON.parse(text);
    return Array.isArray(days) && days.length && days.every(d => d && typeof d.date === 'string' && Array.isArray(d.path) && Array.isArray(d.items)) ? days : null;
  } catch (e) { return null; }
}
const H9 = 9 * 3600e3, DAY = 86400e3;
export const kst = ms => new Date(ms + H9).toISOString();          // 한국 시각 문자열
const dayStart = d => Date.parse(d + 'T00:00:00+09:00');
const dayAdd = (d, n) => kst(dayStart(d) + n * DAY).slice(0, 10);
export function daysOf(t) {
  const out = [];
  for (let d = t.start; d <= (t.end || t.start) && out.length < 400; d = dayAdd(d, 1)) out.push(d);
  return out;
}

// 몇 년 치 파일은 매우 클 수 있어, 통째로 읽지 않고 기록을 하나씩 떼어 본다.
async function eachSegment(file, onSegment, onProgress) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let stage = 0, buf = '', depth = 0, inStr = false, esc = false, carry = '', seen = 0, count = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += value.length;
    onProgress(Math.min(1, seen / file.size));
    let s = value;
    if (stage === 0) {
      buf += s;
      const i = buf.indexOf('"semanticSegments"');
      if (i < 0) { buf = buf.slice(-20); continue; }
      s = buf.slice(i + 18); buf = ''; stage = 1;
    }
    let i = 0;
    if (stage === 1) {
      i = s.indexOf('[');
      if (i < 0) continue;
      i++; stage = 2;
    }
    let from = depth ? 0 : -1;
    for (; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (inStr) {
        if (esc) esc = false;
        else if (c === 92) esc = true;
        else if (c === 34) inStr = false;
      } else if (c === 34) inStr = true;
      else if (c === 123) { if (depth++ === 0) from = i; }
      else if (c === 125) {
        if (--depth === 0) { onSegment(JSON.parse(carry + s.slice(from, i + 1))); count++; carry = ''; from = -1; }
      } else if (c === 93 && depth === 0) { reader.cancel(); return count; }
    }
    if (from >= 0) carry += s.slice(from);
  }
  throw new Error(stage === 0
    ? '구글 타임라인 파일이 아닙니다. 휴대폰 설정에서 내보낸 Timeline.json을 골라 주세요.'
    : '파일이 중간에 끊겨 있습니다. 타임라인을 다시 내보내 주세요.');
}

const metres = (a, b) => {
  const r = Math.PI / 180, x = (b[1] - a[1]) * r * Math.cos((a[0] + b[0]) * r / 2), y = (b[0] - a[0]) * r;
  return Math.hypot(x, y) * 6371000;
};

// 여행 날짜에 드는 기록만 담아 돌려준다: Map(여행 id -> days)
export async function readTimeline(file, trips, onProgress = () => {}) {
  const byDate = new Map(), result = new Map();
  for (const t of trips) {
    const days = daysOf(t).map(date => ({ date, path: [], items: [] }));
    result.set(t.id, days);
    for (const d of days) { if (!byDate.has(d.date)) byDate.set(d.date, []); byDate.get(d.date).push(d); }
  }
  const range = [Infinity, -Infinity];
  const point = (p, t) => { if (p) for (const d of byDate.get(kst(t).slice(0, 10)) || []) d.path.push([p[0], p[1], t]); };

  await eachSegment(file, g => {
    const a = Date.parse(g.startTime), b = Date.parse(g.endTime);
    if (!(a <= b)) return;
    range[0] = Math.min(range[0], a); range[1] = Math.max(range[1], b);
    if (Array.isArray(g.timelinePath)) {
      for (const p of g.timelinePath) {
        const t = p.time ? Date.parse(p.time) : a + (+p.durationMinutesOffsetFromStartTime || 0) * 60000;
        if (!isNaN(t)) point(parseLatLng(p.point), t);
      }
      return;
    }
    if (g.visit) {
      if (g.visit.hierarchyLevel > 0) return;
      const c = g.visit.topCandidate || {}, p = parseLatLng(c.placeLocation && (c.placeLocation.latLng || c.placeLocation));
      if (!p) return;
      let date = kst(a).slice(0, 10);
      for (let n = 0; n < 60 && dayStart(date) < b; n++, date = dayAdd(date, 1)) {
        const d0 = dayStart(date), from = Math.max(a, d0), to = Math.min(b, d0 + DAY);
        for (const d of byDate.get(date) || []) {
          d.items.push({ k: 'v', a: from, b: to, p, id: c.placeId || '', type: c.semanticType || '', before: a < d0, after: b > d0 + DAY });
          d.path.push([p[0], p[1], from], [p[0], p[1], to - 1]);
        }
      }
      return;
    }
    if (g.activity) {
      const v = g.activity, s = parseLatLng(v.start && (v.start.latLng || v.start)), e = parseLatLng(v.end && (v.end.latLng || v.end));
      point(s, a); point(e, b);
      for (const d of byDate.get(kst(a).slice(0, 10)) || [])
        d.items.push({ k: 'm', a, b, mode: (v.topCandidate && v.topCandidate.type) || '', dist: Math.round(+v.distanceMeters || 0) });
    }
  }, onProgress);

  for (const days of result.values()) for (const d of days) {
    d.items.sort((x, y) => x.a - y.a || x.b - y.b);
    d.path.sort((x, y) => x[2] - y[2]);
    const slim = [];
    for (const p of d.path) if (!slim.length || metres(slim[slim.length - 1], p) > 15) slim.push(p);
    d.path = slim;
  }
  return { days: result, range };
}

/* ---------- 백업 ZIP: PC의 YYYY-MM_지역명 폴더 구조 그대로 ---------- */
const CRC = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = u => { let c = -1; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };

async function zip(entries) {   // entries: async iterable of [name, Blob]
  const parts = [], central = [];
  let pos = 0, n = 0;
  for await (const [name, blob] of entries) {
    const nm = new TextEncoder().encode(name), crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(12, 0x21, true);
    h.setUint32(14, crc, true); h.setUint32(18, blob.size, true); h.setUint32(22, blob.size, true); h.setUint16(26, nm.length, true);
    parts.push(h.buffer, nm, blob);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true); c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true); c.setUint32(20, blob.size, true); c.setUint32(24, blob.size, true); c.setUint16(28, nm.length, true);
    c.setUint32(42, pos, true);
    central.push(c.buffer, nm);
    pos += 30 + nm.length + blob.size; n++;
    if (pos > 4e9 || n > 65000) throw new Error('기록이 너무 커서 백업 파일 하나에 담지 못했습니다.');
  }
  const size = central.reduce((s, p) => s + p.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, n, true); e.setUint16(10, n, true); e.setUint32(12, size, true); e.setUint32(16, pos, true);
  return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
}

async function unzip(file) {
  const bad = new Error('백업 파일(ZIP)을 읽지 못했습니다.');
  const tail = await file.slice(Math.max(0, file.size - 66000)).arrayBuffer(), t = new DataView(tail);
  let i = tail.byteLength - 22;
  while (i >= 0 && t.getUint32(i, true) !== 0x06054b50) i--;
  if (i < 0) throw bad;
  const size = t.getUint32(i + 12, true), at = t.getUint32(i + 16, true);
  const cd = await file.slice(at, at + size).arrayBuffer(), v = new DataView(cd), out = new Map();
  for (let p = 0; p + 46 <= cd.byteLength && v.getUint32(p, true) === 0x02014b50;) {
    const flag = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true), len = v.getUint32(p + 20, true);
    const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
    const name = new TextDecoder(flag & 0x800 ? 'utf-8' : 'euc-kr').decode(new Uint8Array(cd, p + 46, nl)).replace(/\\/g, '/').normalize('NFC');
    p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue;
    out.set(name, async () => {
      const h = new DataView(await file.slice(off, off + 30).arrayBuffer());
      const from = off + 30 + h.getUint16(26, true) + h.getUint16(28, true), body = file.slice(from, from + len);
      if (method === 0) return body;
      if (method === 8) return new Response(body.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
      throw bad;
    });
  }
  return out;
}

export async function makeBackup(onProgress) {
  const trips = await db.trips(), names = await db.get('names') || {};
  async function* entries() {
    let n = 0;
    for (const t of trips) {
      onProgress(++n, trips.length);
      const dir = folderName(t), photos = await db.photos(t.id), used = new Set();
      let cover = '';
      const list = photos.map(p => {
        const dot = p.name.lastIndexOf('.'), stem = p.name.slice(0, dot), ext = p.name.slice(dot);
        let nm = p.name;
        for (let k = 2; used.has(nm.toLowerCase()); k++) nm = `${stem} (${k})${ext}`;
        used.add(nm.toLowerCase());
        if (p.id === t.cover) cover = nm;
        return [nm, p.blob];
      });
      yield [`${dir}/memo.md`, new Blob([writeMemo(t, cover)])];
      if (t.days) yield [`${dir}/timeline.json`, new Blob([JSON.stringify({ days: t.days })])];
      for (const [nm, blob] of list) yield [`${dir}/${nm}`, blob];
    }
    yield [NAMES_FILE, new Blob([JSON.stringify(names)])];
  }
  return zip(entries());
}

export const readBackup = async (file, savePhoto, onProgress) => importFiles(await unzip(file), savePhoto, onProgress);

// 휴대폰에 이미 있는 여행은 그대로 두고, 없는 여행만 더한다. files: Map(경로 -> 내용을 주는 함수)
export async function importFiles(files, savePhoto, onProgress, onTrip, known = []) {
  const groups = new Map();
  for (const [path, get] of files) {
    const m = path.match(/(?:^|\/)((\d{4})-(\d{2})_([^/]+))\/([^/]+)$/);
    if (m && !path.includes('_휴지통/')) {
      if (!groups.has(m[1])) groups.set(m[1], { ym: `${m[2]}-${m[3]}`, place: m[4], files: new Map() });
      groups.get(m[1]).files.set(m[5], get);
    }
  }
  if (!groups.size) throw new Error('이 파일에는 여행 폴더(YYYY-MM_지역명)가 없습니다.');
  const have = new Set([...(await db.trips()).map(folderName), ...known]);
  let added = 0, kept = 0, bad = 0, n = 0;
  for (const [dir, g] of groups) {
    onProgress(++n, groups.size);
    if (have.has(dir)) { kept++; continue; }
    const text = async nm => g.files.has(nm) ? (await g.files.get(nm)()).text() : '';
    const m = readMemo(await text('memo.md')), r = (m.date || '').match(/^(\d{4}-\d{2}-\d{2})(?:\s*~\s*(\d{4}-\d{2}-\d{2}))?$/);
    const t = { id: crypto.randomUUID(), place: g.place, start: r ? r[1] : g.ym + '-01', end: r && r[2] || '', line: m.line || '', note: m.note || '', pos: m.pos || '', cover: '' };
    if (!r && m.date) t.note = `날짜: ${m.date}\n${t.note}`.trim();
    if (folderName(t) !== dir) { t.start = g.ym + '-01'; t.end = ''; }
    const days = readDays(await text('timeline.json'));
    if (days) t.days = days;
    await db.putTrip(t);
    const photos = {};
    for (const [nm, get] of [...g.files].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (!/\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(nm)) continue;
      try {
        const id = await savePhoto(t.id, new File([await get()], nm, { lastModified: Date.parse(t.start) + n++ }));
        photos[id] = nm;
        if (nm === m.cover) t.cover = id;
      } catch (e) {
        if (e.drive) { await db.delTrip(t.id); throw e; }   // 받다가 끊기면 반쪽 여행을 남기지 않는다
        bad++;
      }
    }
    if (t.cover) await db.putTrip(t);
    if (onTrip) await onTrip(t, dir, photos);
    added++;
  }
  if (files.has(NAMES_FILE)) {
    try {
      const old = await db.get('names') || {};
      await db.set('names', { ...JSON.parse(await (await files.get(NAMES_FILE)()).text()), ...old });
    } catch (e) { /* 이름표가 깨졌으면 건너뛴다 */ }
  }
  return { added, kept, bad };
}
