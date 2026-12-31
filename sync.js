// 구글 드라이브 백업. 사용자가 직접 배포한 Apps Script(sync.gs)와만 주고받는다.
// 주소와 비밀키는 이 휴대폰의 저장소(kv 'sync')에만 있고 코드에는 적지 않는다.
import { db, folderName, writeMemo, readMemo, readDays, importFiles, NAMES_FILE } from './store.js';

export const goodUrl = s => /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(s);
export const ready = c => !!(c && c.url && c.key);

const stop = msg => Object.assign(new Error(msg), { drive: true });
async function call(cfg, q) {
  let text;
  try {
    const r = await fetch(cfg.url, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...q, key: cfg.key }), signal: AbortSignal.timeout(180000),
    });
    text = await r.text();
  } catch (e) {
    throw stop(navigator.onLine ? "드라이브에 연결하지 못했습니다. 주소가 맞는지, 배포의 액세스 권한이 '모든 사용자'인지 확인해 주세요." : '인터넷에 연결되어 있지 않습니다.');
  }
  let j;
  try { j = JSON.parse(text); } catch (e) { throw stop('드라이브에서 알 수 없는 답이 왔습니다. 잠시 뒤에 다시 해 보고, 계속되면 배포 주소를 확인해 주세요.'); }
  if (!j.ok) throw stop(j.error || '드라이브에서 처리하지 못했습니다.');
  return j;
}
export const hello = cfg => call(cfg, { action: 'hello' });

const toBase64 = blob => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => no(r.error);
  r.readAsDataURL(blob);
});
const fromBase64 = s => new Blob([Uint8Array.from(atob(s), c => c.charCodeAt(0))]);
async function digest(s) {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}
const timelineText = t => (t.days ? JSON.stringify({ days: t.days }) : '');

// 드라이브에 이미 올린 것의 기록. 주소가 바뀌면 처음부터 다시 맞춘다.
async function state(cfg) {
  const s = await db.get('synced');
  return s && s.url === cfg.url ? s : { url: cfg.url, trips: {}, names: '' };
}

/* ---------- 메모와 이동 기록: 휴대폰과 드라이브 가운데 최신인 쪽 ---------- */
// 마지막으로 맞춘 내용, 그때 드라이브의 내용 표시(rev)와 수정 시각, 휴대폰에서 고친 시각이 적히는 이름
const TEXTS = { 'memo.md': ['memo', 'memoRev', 'memoAt', 'memoEdited'], 'timeline.json': ['line', 'lineRev', 'lineAt', 'lineEdited'] };
const textOf = (name, t, s) => (name === 'memo.md' ? writeMemo(t, s.photos[t.cover]) : timelineText(t));
const markOf = async (name, text) => (name === 'memo.md' || !text ? text : digest(text));

// 드라이브의 글을 여행에 넣을 값으로 바꾼다. 비었거나 읽을 수 없으면 null이고, 그때는 휴대폰의 글을 그대로 둔다.
function changeFrom(name, text, t, s) {
  if (name === 'timeline.json') {
    const days = readDays(text);
    return days && { days };
  }
  const m = readMemo(text);
  if (!m.date && !m.line && !m.note && !m.pos && !m.cover) return null;
  const out = { line: m.line || '', note: m.note || '', pos: m.pos || '' };
  const r = (m.date || '').match(/^(\d{4}-\d{2}-\d{2})(?:\s*~\s*(\d{4}-\d{2}-\d{2}))?$/);
  // 달이 바뀌면 폴더 이름과 어긋나므로 날짜는 같은 달 안에서 고친 것만 받는다.
  if (r && r[1].slice(0, 7) === t.start.slice(0, 7) && !isNaN(Date.parse(r[1])) && (!r[2] || (r[2] >= r[1] && !isNaN(Date.parse(r[2]))))) { out.start = r[1]; out.end = r[2] && r[2] !== r[1] ? r[2] : ''; }
  const cover = Object.keys(s.photos).find(id => s.photos[id] === m.cover);
  if (cover) out.cover = cover;
  return out;
}

// 돌려주는 값: 'send' 휴대폰 것을 올릴 차례, 'took' 드라이브 것을 받음, 'same' 할 일 없음, 'wait' 사용자가 고치는 중이라 다음에
// at: 드라이브 파일의 수정 시각. 0이면 파일이 없고, undefined면 예전 sync.gs라 시각을 모른다.
async function settle(cfg, t, s, name, at, take) {
  const [mark, rev, seenAt, edited] = TEXTS[name], text = textOf(name, t, s), mine = await markOf(name, text);
  const dirty = !!text && mine !== s[mark], idle = dirty ? 'send' : 'same';
  if (at === 0 || (at && at === s[seenAt])) return idle;
  const r = await call(cfg, { action: 'get', dir: s.dir, name }), theirs = await fromBase64(r.data).text();
  if (r.rev === s[rev]) { s[seenAt] = r.at; return idle; }
  if (theirs === text) { s[mark] = mine; s[rev] = r.rev; s[seenAt] = r.at; return 'same'; }
  const change = changeFrom(name, theirs, t, s);
  if (!change) { if (!dirty) s[seenAt] = r.at; return idle; }
  if (dirty && !(r.at && t[edited] && r.at > t[edited])) return 'send';   // 덮어쓰기 전에 sync.gs가 드라이브 쪽 사본을 남긴다
  if (dirty) await call(cfg, { action: 'keep', dir: s.dir, name, text });
  const now = await take(t.id, { ...change, [edited]: r.at || Date.now() }, live => textOf(name, live, s) === text);
  if (!now) return 'wait';
  Object.assign(t, now);
  s[mark] = await markOf(name, textOf(name, t, s)); s[rev] = r.rev; s[seenAt] = r.at;
  return 'took';
}
// 드라이브 파일의 수정 시각을 알려 주는 함수. have는 예전 sync.gs일 때 쓰는 파일 이름 목록
const timesOf = (list, dir, have) => name => (list.texts ? (list.texts[dir] || {})[name] || 0 : have && have.has(name) ? undefined : 0);
const namesIn = async (cfg, dir) => new Set((await call(cfg, { action: 'files', dir })).files.map(f => f.name));

// 아직 드라이브에 올리지 않은 파일 수. 인터넷 없이 센다.
export async function pending(cfg) {
  const st = await state(cfg);
  let n = 0;
  for (const t of await db.trips()) {
    const s = st.trips[t.id] || { photos: {} };
    n += (await db.photoIds(t.id)).filter(id => !s.photos[id]).length;
    for (const name in TEXTS) { const text = textOf(name, t, s); if (text && await markOf(name, text) !== s[TEXTS[name][0]]) n++; }
  }
  const names = await db.get('names') || {};
  return n + (Object.keys(names).length && JSON.stringify(names) !== st.names ? 1 : 0);
}

// 달라진 것만 올리고, 드라이브에서 더 나중에 고친 메모와 이동 기록은 take로 받는다. full이면 드라이브에서 없어진 파일도 찾아 다시 올린다.
export async function push(cfg, full, take, onProgress = () => {}) {
  const st = await state(cfg), keep = () => db.set('synced', st), trips = await db.trips();
  let sent = 0, copied = 0, took = 0, n = 0;
  const list = trips.length ? await call(cfg, { action: 'list', texts: true }) : {};
  if (trips.length) st.old = !list.texts;
  for (const t of trips) {
    onProgress(++n, trips.length);
    const dir = folderName(t);
    let s = st.trips[t.id], was = dir, have = null;
    if (s && s.dir !== dir) {
      if ((await call(cfg, { action: 'rename', from: s.dir, to: dir })).moved) { was = s.dir; s.dir = dir; await keep(); } else s = null;
    }
    if (!s) s = st.trips[t.id] = { dir, photos: {} };
    if (full) {
      have = await namesIn(cfg, dir);
      for (const [id, nm] of Object.entries(s.photos)) if (!have.has(nm)) delete s.photos[id];
      if (!have.has('memo.md')) s.memo = undefined;
      if (!have.has('timeline.json')) s.line = undefined;
    }
    for (const p of await db.photos(t.id)) {
      if (s.photos[p.id]) continue;
      s.photos[p.id] = (await call(cfg, { action: 'put', dir, name: p.name, type: p.blob.type, data: await toBase64(p.blob) })).name;
      sent++; await keep();
    }
    for (const name in TEXTS) {
      const [mark, rev, seenAt] = TEXTS[name], todo = await settle(cfg, t, s, name, timesOf(list, was, have)(name), take);
      if (todo === 'took') took++;
      if (todo === 'send') {
        const text = textOf(name, t, s), r = await call(cfg, { action: 'put', dir, name, text, seen: s[rev] || '' });
        s[mark] = await markOf(name, text); s[rev] = r.rev; s[seenAt] = r.at; sent++; copied += r.copied ? 1 : 0;
      }
      await keep();
    }
  }
  const names = await db.get('names') || {}, text = JSON.stringify(names);
  if (Object.keys(names).length && (full || text !== st.names)) {
    await call(cfg, { action: 'put', dir: '', name: NAMES_FILE, text });
    st.names = text;
  }
  await keep();
  return { trips: trips.length, sent, copied, took };
}

// 휴대폰에 없는 여행은 받아 더하고, 이미 있는 여행은 드라이브 쪽이 최신인 메모와 이동 기록만 받는다.
export async function pull(cfg, savePhoto, take, onProgress) {
  const list = await call(cfg, { action: 'list', texts: true }), { dirs, names } = list;
  if (!dirs.length) throw stop('드라이브에 여행 폴더가 아직 없습니다.');
  const st = await state(cfg), have = new Set(), files = new Map(), revs = {};
  let took = 0;
  st.old = !list.texts;
  for (const t of await db.trips()) {
    const s = st.trips[t.id] || { dir: folderName(t), photos: {} };
    have.add(folderName(t)).add(s.dir);
    if (!dirs.includes(s.dir)) continue;
    const at = timesOf(list, s.dir, list.texts ? null : await namesIn(cfg, s.dir));
    for (const name in TEXTS) if (await settle(cfg, t, s, name, at(name), take) === 'took') took++;
    st.trips[t.id] = s;
    await db.set('synced', st);
  }
  const getter = (dir, name) => async () => {
    const r = await call(cfg, { action: 'get', dir, name });
    revs[`${dir}/${name}`] = r;
    return fromBase64(r.data);
  };
  for (const dir of dirs) {
    if (have.has(dir)) { files.set(`${dir}/memo.md`, null); continue; }   // 이미 있는 여행은 받지 않는다
    for (const f of (await call(cfg, { action: 'files', dir })).files) files.set(`${dir}/${f.name}`, getter(dir, f.name));
  }
  if (names) files.set(NAMES_FILE, getter('', NAMES_FILE));
  if (![...files.keys()].some(k => k.includes('/'))) throw stop('드라이브의 여행 폴더가 모두 비어 있습니다.');
  const r = await importFiles(files, savePhoto, onProgress, async (t, dir, photos) => {
    const memo = revs[`${dir}/memo.md`] || {}, line = revs[`${dir}/timeline.json`] || {};
    st.trips[t.id] = {
      dir, photos, memoRev: memo.rev, memoAt: memo.at, lineRev: line.rev, lineAt: line.at,
      memo: memo.rev ? writeMemo(t, photos[t.cover]) : undefined, line: line.rev && t.days ? await digest(timelineText(t)) : undefined,
    };
    await db.set('synced', st);
  }, have);
  return { ...r, took };
}
