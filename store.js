// 휴대폰 안 저장소, 메모 형식, 백업 파일(ZIP). 여기서 네트워크로 보내는 것은 없다(드라이브 백업은 sync.js).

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

/* ---------- 직접 더한 명소 ---------- */
// kv 'spots': { 지역 코드: { 명소: 고친 시각 } }. 지운 것은 시각을 음수로 남겨, 다른 기기와 합쳐도 되살아나지 않게 한다.
export const mySpots = (all, code) => Object.entries(all[code] || {}).filter(([, t]) => t > 0).sort((a, b) => a[1] - b[1]).map(([n]) => n);
export async function setSpot(code, name, on) {
  const all = await db.get('spots') || {}, was = Math.abs((all[code] || {})[name] || 0), at = Math.max(Date.now(), was + 1);
  all[code] = { ...all[code], [name]: on ? at : -at };
  await db.set('spots', all);
  return all;
}
// 다른 곳에서 온 명소를 합친다. 같은 명소는 나중에 고친 쪽을 따른다. 바뀐 것이 있으면 true
export async function mergeSpots(from) {
  const all = await db.get('spots') || {};
  let changed = false;
  for (const [code, l] of Object.entries(from || {})) {
    if (!/^\d{5}$/.test(code) || !l || typeof l !== 'object') continue;
    for (const [name, t] of Object.entries(l)) {
      if (!name.trim() || name.length > 30 || !Number.isFinite(t) || !t || Math.abs(t) <= Math.abs((all[code] || {})[name] || 0)) continue;
      all[code] = { ...all[code], [name]: t }; changed = true;
    }
  }
  if (changed) await db.set('spots', all);
  return changed;
}
const SPOTFILE = '여행지도_명소.json';   // 백업 ZIP 안의 이름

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
// 여행 장소 하나. 지금은 이름만 쓰고, 나머지 칸은 정식 앱에서 채울 자리다.
export const placeOf = p => ({ address: '', naverUrl: '', lat: null, lng: null, ...p, name: one(p.name).normalize('NFC').replace(/\|/g, '/') });
// 메모에는 '이름 | 이름'으로 적고, 이름 말고도 채워진 칸이 있으면 잃지 않도록 JSON으로 적는다.
const writePlaces = l => (l.some(p => p.address || p.naverUrl || p.lat !== null || p.lng !== null) ? JSON.stringify(l) : l.map(p => p.name).join(' | '));
function readPlaces(s) {
  let l;
  try { l = s.startsWith('[') && JSON.parse(s); } catch (e) { /* 대괄호로 시작하는 이름 */ }
  l = (Array.isArray(l) ? l : s.split('|').map(name => ({ name }))).filter(p => p && typeof p === 'object').map(placeOf).filter(p => p.name);
  return l.filter((p, i) => l.findIndex(q => q.name === p.name) === i);
}
export const dateText = t => t.start + (t.end && t.end !== t.start ? ` ~ ${t.end}` : '');
export const folderName = t => `${t.start.slice(0, 7)}_${t.place}`;
export const writeMemo = (t, cover) => `날짜: ${dateText(t)}\n한줄: ${one(t.line)}\n대표사진: ${cover || ''}\n위치: ${one(t.pos)}\n${t.color ? `색상: ${t.color}\n` : ''}${t.places ? `장소: ${writePlaces(t.places)}\n` : ''}\n${(t.note || '').trim()}\n`;

const KEYS = { '날짜': 'date', '한줄': 'line', '대표사진': 'cover', '위치': 'pos', '색상': 'color', '장소': 'places' };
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
  out.color = /^#[0-9a-f]{6}$/i.test(out.color || '') ? out.color.toLowerCase() : '';
  if (out.places !== undefined) out.places = readPlaces(out.places);   // 장소 줄이 없으면 undefined
  return out;
}

/* ---------- 날짜 ---------- */
const H9 = 9 * 3600e3, DAY = 86400e3;
export const kst = ms => new Date(ms + H9).toISOString();          // 한국 시각 문자열
const dayStart = d => Date.parse(d + 'T00:00:00+09:00');
const dayAdd = (d, n) => kst(dayStart(d) + n * DAY).slice(0, 10);
export function daysOf(t) {
  const out = [];
  for (let d = t.start; d <= (t.end || t.start) && out.length < 400; d = dayAdd(d, 1)) out.push(d);
  return out;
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
  const trips = await db.trips();
  async function* entries() {
    let n = 0;
    const spots = await db.get('spots');
    if (spots) yield [SPOTFILE, new Blob([JSON.stringify(spots)])];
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
      for (const [nm, blob] of list) yield [`${dir}/${nm}`, blob];
    }
  }
  return zip(entries());
}

export async function readBackup(file, savePhoto, onProgress) {
  const files = await unzip(file), spots = files.get(SPOTFILE);
  if (spots) {
    try { await mergeSpots(JSON.parse(await (await spots()).text())); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    if (files.size === 1) return { added: 0, kept: 0, bad: 0 };
  }
  return importFiles(files, savePhoto, onProgress);
}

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
    const t = { id: crypto.randomUUID(), place: g.place, start: r ? r[1] : g.ym + '-01', end: r && r[2] || '', line: m.line || '', note: m.note || '', pos: m.pos || '', color: m.color, places: m.places, cover: '' };
    if (!r && m.date) t.note = `날짜: ${m.date}\n${t.note}`.trim();
    if (folderName(t) !== dir) { t.start = g.ym + '-01'; t.end = ''; }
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
  return { added, kept, bad };
}
