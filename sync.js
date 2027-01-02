// 구글 드라이브 백업. 사용자가 직접 배포한 Apps Script(sync.gs)와만 주고받는다.
// 주소와 비밀키는 이 휴대폰의 저장소(kv 'sync')에만 있고 코드에는 적지 않는다.
import { db, folderName, writeMemo, readMemo, importFiles, mergeSpots } from './store.js';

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
// 드라이브에 이미 올린 것의 기록. 주소가 바뀌면 처음부터 다시 맞춘다.
async function state(cfg) {
  const s = await db.get('synced');
  return s && s.url === cfg.url ? s : { url: cfg.url, trips: {} };
}

/* ---------- 메모: 휴대폰과 드라이브 가운데 최신인 쪽 ---------- */
// 여행마다 적어 두는 것: memo 마지막으로 맞춘 내용, memoRev와 memoAt 그때 드라이브의 내용 표시와 수정 시각. 휴대폰에서 고친 시각은 여행의 memoEdited
const MEMO = 'memo.md', memoOf = (t, s) => writeMemo(t, s.photos[t.cover]);

// 드라이브의 글을 여행에 넣을 값으로 바꾼다. 비었거나 읽을 수 없으면 null이고, 그때는 휴대폰의 글을 그대로 둔다.
function changeFrom(text, t, s) {
  const m = readMemo(text);
  if (!m.date && !m.line && !m.note && !m.pos && !m.cover && !m.color && !m.places) return null;
  const out = { line: m.line || '', note: m.note || '', pos: m.pos || '' };
  const r = (m.date || '').match(/^(\d{4}-\d{2}-\d{2})(?:\s*~\s*(\d{4}-\d{2}-\d{2}))?$/);
  // 달이 바뀌면 폴더 이름과 어긋나므로 날짜는 같은 달 안에서 고친 것만 받는다.
  if (r && r[1].slice(0, 7) === t.start.slice(0, 7) && !isNaN(Date.parse(r[1])) && (!r[2] || (r[2] >= r[1] && !isNaN(Date.parse(r[2]))))) { out.start = r[1]; out.end = r[2] && r[2] !== r[1] ? r[2] : ''; }
  const cover = Object.keys(s.photos).find(id => s.photos[id] === m.cover);
  if (cover) out.cover = cover;
  if (m.color) out.color = m.color;   // 색상 줄이 없거나 잘못 적혔으면 휴대폰의 색을 그대로 둔다
  if (m.places) out.places = m.places;   // 장소 줄이 없으면 휴대폰의 장소를 그대로 둔다
  return out;
}

// 돌려주는 값: 'send' 휴대폰 것을 올릴 차례, 'took' 드라이브 것을 받음, 'same' 할 일 없음, 'wait' 사용자가 고치는 중이라 다음에
// at: 드라이브 파일의 수정 시각. 0이면 파일이 없고, undefined면 예전 sync.gs라 시각을 모른다.
async function settle(cfg, t, s, at, take) {
  const text = memoOf(t, s), dirty = text !== s.memo, idle = dirty ? 'send' : 'same';
  if (at === 0 || (at && at === s.memoAt)) return idle;
  const r = await call(cfg, { action: 'get', dir: s.dir, name: MEMO }), theirs = await fromBase64(r.data).text();
  if (r.rev === s.memoRev) { s.memoAt = r.at; return idle; }
  if (theirs === text) { s.memo = text; s.memoRev = r.rev; s.memoAt = r.at; return 'same'; }
  const change = changeFrom(theirs, t, s);
  if (!change) { if (!dirty) s.memoAt = r.at; return idle; }
  if (dirty && !(r.at && t.memoEdited && r.at > t.memoEdited)) return 'send';   // 덮어쓰기 전에 sync.gs가 드라이브 쪽 사본을 남긴다
  if (dirty) await call(cfg, { action: 'keep', dir: s.dir, name: MEMO, text });
  const now = await take(t.id, { ...change, memoEdited: r.at || Date.now() }, live => memoOf(live, s) === text);
  if (!now) return 'wait';
  Object.assign(t, now);
  s.memo = memoOf(t, s); s.memoRev = r.rev; s.memoAt = r.at;
  return 'took';
}
// 드라이브에 있는 메모의 수정 시각. have는 예전 sync.gs일 때 쓰는 파일 이름 목록
const memoTime = (list, dir, have) => (list.texts ? (list.texts[dir] || {})[MEMO] || 0 : have && have.has(MEMO) ? undefined : 0);
const namesIn = async (cfg, dir) => new Set((await call(cfg, { action: 'files', dir })).files.map(f => f.name));

/* ---------- 직접 더한 명소 ---------- */
// 여행 폴더가 아니라 맨 위 폴더의 공용 파일에 '명소:지역 코드' 칸으로 적는다. sync.gs는 이 파일을 칸별로 합치므로 다른 내용은 그대로 남는다.
const COMMON = '여행지도_장소이름.json', CELL = '명소:';
// 돌려주는 값: 휴대폰에 새로 들어온 것이 있으면 true
async function settleSpots(cfg, st, exists) {
  const theirs = {};
  if (exists) {
    const r = await call(cfg, { action: 'get', name: COMMON });
    let j;
    try { j = JSON.parse((await fromBase64(r.data).text()).replace(/^\uFEFF/, '') || '{}'); } catch (e) { throw stop(`드라이브의 ${COMMON} 파일이 깨져 명소를 맞추지 못했습니다.`); }
    for (const [k, v] of Object.entries(j || {})) if (k.startsWith(CELL)) theirs[k.slice(CELL.length)] = v;
  }
  const got = await mergeSpots(theirs), mine = await db.get('spots') || {};
  const todo = Object.entries(mine).filter(([code, l]) => Object.entries(l).some(([name, t]) => (theirs[code] || {})[name] !== t));
  if (todo.length) await call(cfg, { action: 'put', name: COMMON, text: JSON.stringify(Object.fromEntries(todo.map(([code, l]) => [CELL + code, l]))) });
  st.spots = JSON.stringify(mine);
  await db.set('synced', st);
  return got;
}
const spotsLeft = async st => JSON.stringify(await db.get('spots') || {}) !== (st.spots || '{}');

// 아직 드라이브에 올리지 않은 파일 수. 인터넷 없이 센다.
export async function pending(cfg) {
  const st = await state(cfg);
  let n = await spotsLeft(st) ? 1 : 0;
  for (const t of await db.trips()) {
    const s = st.trips[t.id] || { photos: {} };
    n += (await db.photoIds(t.id)).filter(id => !s.photos[id]).length;
    if (memoOf(t, s) !== s.memo) n++;
  }
  return n;
}

// 달라진 것만 올리고, 드라이브에서 더 나중에 고친 메모는 take로 받는다. full이면 드라이브에서 없어진 파일도 찾아 다시 올린다.
export async function push(cfg, full, take, onProgress = () => {}) {
  const st = await state(cfg), keep = () => db.set('synced', st), trips = await db.trips();
  let sent = 0, copied = 0, took = 0, n = 0;
  const any = trips.length || await spotsLeft(st), list = any ? await call(cfg, { action: 'list', texts: true }) : {};
  if (any) st.old = !list.texts;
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
      if (!have.has(MEMO)) s.memo = undefined;
    }
    for (const p of await db.photos(t.id)) {
      if (s.photos[p.id]) continue;
      s.photos[p.id] = (await call(cfg, { action: 'put', dir, name: p.name, type: p.blob.type, data: await toBase64(p.blob) })).name;
      sent++; await keep();
    }
    const todo = await settle(cfg, t, s, memoTime(list, was, have), take);
    if (todo === 'took') took++;
    if (todo === 'send') {
      const text = memoOf(t, s), r = await call(cfg, { action: 'put', dir, name: MEMO, text, seen: s.memoRev || '' });
      s.memo = text; s.memoRev = r.rev; s.memoAt = r.at; sent++; copied += r.copied ? 1 : 0;
    }
    await keep();
  }
  await keep();
  const spots = any ? await settleSpots(cfg, st, list.names) : false;
  return { trips: trips.length, sent, copied, took, spots };
}

// 휴대폰에 없는 여행은 받아 더하고, 이미 있는 여행은 드라이브 쪽이 최신인 메모만 받는다.
export async function pull(cfg, savePhoto, take, onProgress) {
  const list = await call(cfg, { action: 'list', texts: true }), { dirs } = list;
  const st = await state(cfg), spots = list.names ? await settleSpots(cfg, st, true) : false;
  if (!dirs.length) { if (spots) return { added: 0, kept: 0, bad: 0, took: 0 }; throw stop('드라이브에 여행 폴더가 아직 없습니다.'); }
  const have = new Set(), files = new Map(), revs = {};
  let took = 0;
  st.old = !list.texts;
  for (const t of await db.trips()) {
    const s = st.trips[t.id] || { dir: folderName(t), photos: {} };
    have.add(folderName(t)).add(s.dir);
    if (!dirs.includes(s.dir)) continue;
    if (await settle(cfg, t, s, memoTime(list, s.dir, list.texts ? null : await namesIn(cfg, s.dir)), take) === 'took') took++;
    st.trips[t.id] = s;
    await db.set('synced', st);
  }
  const getter = (dir, name) => async () => {
    const r = await call(cfg, { action: 'get', dir, name });
    revs[`${dir}/${name}`] = r;
    return fromBase64(r.data);
  };
  for (const dir of dirs) {
    if (have.has(dir)) { files.set(`${dir}/${MEMO}`, null); continue; }   // 이미 있는 여행은 받지 않는다
    for (const f of (await call(cfg, { action: 'files', dir })).files) if (f.name !== 'timeline.json') files.set(`${dir}/${f.name}`, getter(dir, f.name));
  }
  if (![...files.keys()].some(k => k.includes('/'))) throw stop('드라이브의 여행 폴더가 모두 비어 있습니다.');
  const r = await importFiles(files, savePhoto, onProgress, async (t, dir, photos) => {
    const memo = revs[`${dir}/${MEMO}`] || {};
    st.trips[t.id] = { dir, photos, memoRev: memo.rev, memoAt: memo.at, memo: memo.rev ? writeMemo(t, photos[t.cover]) : undefined };
    await db.set('synced', st);
  }, have);
  return { ...r, took };
}
