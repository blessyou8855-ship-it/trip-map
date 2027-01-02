import { db, locate, inKorea, daysOf, dateText, folderName, kst, makeBackup, readBackup } from './store.js';
import { goodUrl, ready, hello, push, pull, pending } from './sync.js';
import { readExif, addExif } from './exif.js';
import { TravelMap, HOME, MINT, areasAt } from './map.js';

const $ = id => document.getElementById(id);
const sheet = $('sheet');
function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props || {});
  n.append(...kids.flat().filter(k => k !== null && k !== undefined));
  return n;
}
const btn = (text, cls, fn) => { const b = el('button', { type: 'button', className: cls, textContent: text }); b.onclick = fn; return b; };

let toastTimer = 0;
function toast(msg, bad) {
  $('toast').textContent = msg;
  $('toast').className = bad ? 'show bad' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').className = ''; }, bad ? 9000 : 4000);
}
const explain = e => (e && e.name === 'QuotaExceededError' ? '휴대폰 저장 공간이 부족합니다.' : (e && e.message) || '처리하지 못했습니다.');

/* ---------- 상태 ---------- */
let trips = [], form = null, waiting = [];
let urls = [];
const blobUrl = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
const posOf = t => locate(t.pos, t.place).pos || null;
const colorOf = t => t.color || MINT;
const go = h => { if (location.hash.slice(1) === h) route(); else location.hash = h; };
const swap = h => { history.replaceState(null, '', '#' + h); route(); };

async function reload() {
  trips = (await db.trips()).sort((a, b) => b.start.localeCompare(a.start));
}

/* ---------- 지도 ---------- */
const map = new TravelMap($('map'), hit => {
  if (form) { if (inKorea(hit.pos)) form.pick(hit.pos); return; }
  if (hit.call) { go(hit.call.to); return; }
  if (!hit.area) return;
  const ids = (byArea.get(hit.area) || []).map(t => t.id);
  if (!ids.length) toast(`${hit.area.name}에는 아직 여행 기록이 없습니다.`);
  else if (ids.length > 1) go('r/' + hit.area.code);
  else if (location.hash !== '#t/' + ids[0]) go('t/' + ids[0]);
});

/* ---------- 다녀온 지역 ---------- */
let byArea = new Map(), shots = null, scanning = null;   // 지역별 여행, 여행별 사진 위치 { 여행 id: [사진 목록, [위도, 경도]...] }
const areasOf = t => [...new Set([...(posOf(t) ? [posOf(t)] : []), ...((shots && shots[t.id]) || []).slice(1)].flatMap(areasAt))];
// 한 지역에 여러 번 갔으면 색을 고른 여행 가운데 가장 최근 것의 색으로 칠한다. 여행 하나를 보거나 고칠 때는 그 여행의 색이 먼저다.
function paintAreas() {
  byArea = new Map();
  for (const t of trips) for (const a of areasOf(t)) byArea.set(a, [...(byArea.get(a) || []), t]);
  map.seen = new Map([...byArea].map(([a, l]) => [a, colorOf(l.find(t => t.color) || l[0])]));
  const [k, id] = location.hash.slice(1).split('/'), t = (k === 't' || k === 'p') && trips.find(x => x.id === id);
  const one = form ? form.look() : t;
  map.now = one ? areasOf(one) : [];
  for (const a of map.now) map.seen.set(a, colorOf(one));
  if (!one) map.calls = homeCalls();
  map.draw();
}
// 지도 둘레의 원형 사진. 지역마다 하나씩, 그 지역의 가장 최근 여행 대표사진을 쓴다.
function homeCalls() {
  const spots = new Map();
  for (const t of trips) {
    const pos = posOf(t) || ((shots && shots[t.id]) || [])[1];
    if (!pos || !t.thumb) continue;
    const a = areasAt(pos)[0], s = spots.get(a || t.id);
    if (!s) spots.set(a || t.id, { pos, color: map.seen.get(a) || colorOf(t), ...pic(`${t.id} ${t.cover} ${t.count} ${t.thumb.size}`, t.thumb), count: 1, to: 't/' + t.id });
    else if (a) { s.count++; s.to = 'r/' + a.code; }
  }
  return [...spots.values()];
}
// 정사각형으로 잘라 줄여 둔 사진. 아직 준비되지 않았으면 null을 주고, 준비되면 지도를 다시 그린다.
const cut = new Map(), pic = (key, blob) => ({ key, img: round(key, blob) });
function round(key, blob) {
  if (cut.has(key)) return cut.get(key);
  cut.set(key, null);
  (async () => {
    const img = await createImageBitmap(blob), n = Math.min(img.width, img.height);
    const c = el('canvas', { width: 180, height: 180 }), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, (img.width - n) / 2, (img.height - n) / 2, n, n, 0, 0, 180, 180); img.close();
    cut.set(key, c);
    for (const l of map.calls) if (l.key === key) l.img = c;
    map.draw();
  })().catch(() => {});
  return null;
}
// 사진의 위치는 사진이 바뀐 여행만 다시 읽어 적어 두고, 지도는 먼저 그린 뒤에 마저 칠한다.
async function scanPhotos() {
  const old = shots, next = {};
  let changed = Object.keys(old).length !== trips.length;
  for (const t of trips) {
    const sig = (await db.photoIds(t.id)).join();
    if (old[t.id] && old[t.id][0] === sig) { next[t.id] = old[t.id]; continue; }
    const at = new Map();
    for (const p of sig ? await db.photos(t.id) : []) {
      const g = p.gps === undefined ? (await readExif(p.blob)).gps : p.gps;
      if (g) at.set(g.map(x => x.toFixed(2)).join(), g);
    }
    next[t.id] = [sig, ...at.values()]; changed = true;
  }
  if (!changed) return;
  shots = next;
  await db.set('shots', next);
  paintAreas();
}
const scan = () => { scanning = (scanning || Promise.resolve()).then(scanPhotos).catch(() => {}); };
$('zin').onclick = () => map.zoom(1.6);
$('zout').onclick = () => map.zoom(1 / 1.6);
let homeFit = () => {};
$('fit').onclick = () => homeFit();

function setTiles(on) {
  map.useTiles = on;
  $('detail').setAttribute('aria-pressed', on);
  $('osm').hidden = !on;
  map.draw();
}
$('detail').onclick = async () => {
  if (map.useTiles) { setTiles(false); db.set('tiles', false); return; }
  if (await db.get('tilesAsked')) { setTiles(true); db.set('tiles', true); return; }
  $('askTiles').showModal();
};
$('tilesYes').onclick = () => { $('askTiles').close(); setTiles(true); db.set('tiles', true); db.set('tilesAsked', true); };
$('tilesNo').onclick = () => $('askTiles').close();

function clearMap() { map.draft = null; map.now = []; map.trail = []; map.calls = []; }
function mapHome() {
  clearMap();
  paintAreas();
  homeFit = () => map.fit(HOME);
  homeFit();
}

/* ---------- 목록 ---------- */
let installEvent = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; if (!location.hash.slice(1)) route(); });

function tripRow(t, fn) {
  const thumb = t.thumb ? el('img', { src: blobUrl(t.thumb), alt: '' }) : el('span', { className: 'nothumb', textContent: '사진 없음' });
  const b = el('button', { type: 'button', className: 'row' }, thumb, el('span', { className: 'rowtext' },
    el('strong', { textContent: t.place }), el('span', { className: 'date', textContent: dateText(t) }),
    t.line ? el('span', { textContent: t.line }) : null,
    posOf(t) ? null : el('span', { className: 'warnmark', textContent: '위치 확인 필요' })));
  b.onclick = fn;
  return b;
}
function rows(list, fn) {
  const out = [];
  let year = '';
  for (const t of list) {
    if (t.start.slice(0, 4) !== year) { year = t.start.slice(0, 4); out.push(el('h2', { className: 'year', textContent: year + '년' })); }
    out.push(tripRow(t, () => fn(t)));
  }
  return out;
}

async function showList(only, title) {
  document.body.className = 'v-list';
  const list = only || trips, kids = [];
  if (only) { kids.push(el('div', { className: 'bar' }, btn('← 전체 목록', 'link', () => go('')))); if (title) kids.push(el('h1', { textContent: title })); }
  else {
    kids.push(el('div', { className: 'head' }, el('h1', { textContent: '국내 여행 지도' }),
      el('p', { className: 'date', textContent: `여행 ${trips.length}번, 사진 ${trips.reduce((s, t) => s + (t.count || 0), 0)}장` }),
      Object.assign(btn('', 'status', () => go('drive')), { id: 'drivestate', hidden: true })));
    if (installEvent) kids.push(btn('홈 화면에 앱으로 설치', 'plain wide', async () => { const e = installEvent; installEvent = null; e.prompt(); await e.userChoice; route(); }));
    kids.push(btn('+ 여행 추가', 'primary wide', () => go('new')));
  }
  if (!list.length) kids.push(el('p', { className: 'empty', textContent: '첫 여행을 넣어 보세요. 지역명과 날짜만 있으면 됩니다.' }));
  kids.push(...rows(list, t => go('t/' + t.id)));
  if (!only) {
    const last = await db.get('lastBackup'), drive = ready(await db.get('sync'));
    kids.push(el('section', { className: 'tools' }, el('h2', { textContent: '기록 관리' }),
      trips.length ? btn('백업 파일 만들기', 'plain wide', backup) : null,
      btn('백업 파일 불러오기', 'plain wide', restore),
      btn('구글 드라이브 백업', 'plain wide', () => go('drive')),
      el('p', { className: 'date', textContent: drive ? await driveNote()
        : '사진과 기록은 이 휴대폰 안에만 있습니다. 앱이나 크롬 데이터를 지우면 함께 사라지니 여행을 넣은 뒤에는 백업해 두세요. ' + (last ? `마지막 백업 ${last}` : '아직 백업한 적이 없습니다.') }),
      el('p', { className: 'date', textContent: '지역 경계: 통계청 SGIS(공공누리 제1유형), 가공 vuski/admdongkor(CC BY 4.0)를 시·군으로 합치고 단순화' })));
  }
  sheet.replaceChildren(...kids);
  sheet.scrollTop = 0;
  showState();
  mapHome();
}

/* ---------- 여행 하나 ---------- */
async function keepScroll() { const y = sheet.scrollTop; await route(); sheet.scrollTop = y; }

async function showTrip(t) {
  document.body.className = 'v-trip';
  const photos = await sortedPhotos(t);
  // 예전에 넣은 사진은 위치를 읽은 적이 없으므로 처음 열 때 한 번 읽어 둔다.
  await Promise.all(photos.filter(p => p.gps === undefined).map(async p => { const x = await readExif(p.blob); p.gps = x.gps; p.shot = x.at; await db.putPhoto(p); }));
  clearMap();
  const pos = posOf(t);
  const trail = photos.filter(p => p.gps && p.shot).sort((a, b) => a.shot - b.shot);
  map.trail = trail.map(p => p.gps);
  paintAreas();
  // 위치가 있는 사진은 찍은 곳에서, 없으면 대표사진을 여행 지역에서 꺼내 보여 준다. 많으면 고르게 여섯 장만 고른다.
  const spots = photos.map((p, i) => ({ p, i })).filter(x => x.p.gps), few = spots.length > 6 ? [0, 1, 2, 3, 4, 5].map(k => spots[Math.round(k * (spots.length - 1) / 5)]) : spots;
  map.calls = (few.length || !photos.length || !pos ? few : [{ p: photos[0], i: 0 }]).map(({ p, i }) => ({ pos: p.gps || pos, color: colorOf(t), ...pic(p.id, p.thumb), count: 1, to: `p/${t.id}/${i}` }));
  const pts = [...map.trail, ...(pos ? [pos] : [])];
  homeFit = () => (map.trail.length ? map.fit(pts, 11) : pos ? map.fit([pos], 9) : map.fit(HOME));
  homeFit();

  const kids = [
    el('div', { className: 'bar' }, btn('← 전체 목록', 'link', () => go('')), el('span', { className: 'gap' }), btn('수정', 'link', () => go('e/' + t.id))),
    el('h1', { textContent: t.place }), el('p', { className: 'date', textContent: dateText(t) }),
    t.line ? el('p', { className: 'line', textContent: t.line }) : null,
    t.note ? el('p', { className: 'note', textContent: t.note }) : null,
    pos ? null : el('p', { className: 'problem', textContent: "위치를 찾지 못했습니다. '수정'을 눌러 지도에서 찍어 주세요." }),
  ];
  const grid = el('div', { className: 'grid' });
  photos.forEach((p, i) => {
    const b = el('button', { type: 'button' }, el('img', { src: blobUrl(p.thumb), alt: `${t.place} 사진 ${i + 1}`, loading: 'lazy' }));
    b.onclick = () => go(`p/${t.id}/${i}`);
    grid.append(b);
  });
  kids.push(photos.length ? grid : null, ...photoButtons('+ 사진 추가', l => addPhotos(t, l)),
    trail.length > 1 ? el('p', { className: 'date', textContent: `보라색 점선은 위치가 있는 사진 ${trail.length}장을 찍은 순서대로 이은 것입니다.` })
      : photos.length > 1 ? el('p', { className: 'date', textContent: "위치와 촬영 시각이 담긴 사진이 2장 이상이면 지도에 동선을 잇습니다. 휴대폰의 사진 선택창이 위치를 빼는 경우가 있으니, 그때는 '파일에서 고르기'로 카메라(DCIM) 폴더에서 골라 주세요." }) : null);
  sheet.replaceChildren(...kids.filter(Boolean));
  sheet.scrollTop = 0;
}

/* ---------- 사진 ---------- */
async function sortedPhotos(t) {
  const l = (await db.photos(t.id)).sort((a, b) => a.time - b.time || a.name.localeCompare(b.name));
  const i = l.findIndex(p => p.id === t.cover);
  if (i > 0) l.unshift(...l.splice(i, 1));
  return l;
}
async function draw(img, max, q) {
  const k = Math.min(1, max / Math.max(img.width, img.height)), c = el('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
  if (!b) throw new Error('사진을 줄이지 못했습니다.');
  return b;
}
// 새 사진은 긴 쪽 1600픽셀 JPEG로 줄여 담고, how가 'raw'면 원본을 그대로 담는다. 백업에서 되살리는 사진('import')은 2560픽셀까지 그대로 둔다.
// 줄인 사진에도 촬영 시각과 위치는 남긴다. 갤러리 원본은 건드리지 않는다.
async function savePhoto(trip, file, how = 'fit') {
  const img = await createImageBitmap(file);
  try {
    const max = how === 'import' ? 2560 : 1600, fits = Math.max(img.width, img.height) <= max && (how === 'import' || file.size <= 1.5e6);
    const small = (how === 'raw' ? file.size <= 30e6 : fits) && file.type !== 'image/heic' && /\.(jpe?g|png|webp)$/i.test(file.name), exif = await readExif(file);
    const name = (file.name || '사진.jpg').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
    const p = {
      id: crypto.randomUUID(), trip, time: exif.at || file.lastModified || Date.now(), shot: exif.at, gps: exif.gps,
      name: small ? name : name.replace(/\.[^.]*$/, '') + '.jpg',
      blob: small ? new Blob([await file.arrayBuffer()], { type: { png: 'image/png', webp: 'image/webp' }[name.split('.').pop().toLowerCase()] || 'image/jpeg' }) : addExif(await draw(img, max, how === 'import' ? 0.9 : 0.82), exif),
      thumb: await draw(img, 640, 0.82),
    };
    await db.putPhoto(p);
    return p.id;
  } finally { img.close(); }
}
async function syncThumb(t) {
  const l = await sortedPhotos(t);
  t.count = l.length;
  t.thumb = l.length ? l[0].thumb : null;
  await db.putTrip(t);
  soon();
}
function pickFile(accept, multiple, fn) {
  const i = el('input', { type: 'file', accept, multiple });
  i.onchange = () => { if (i.files.length) fn([...i.files]); };
  i.click();
}
const pickPhotos = fn => pickFile('image/*', true, fn);
const keepPhoto = (trip, file) => savePhoto(trip, file, 'import');
let raw = false;   // '원본 그대로'는 한 번 넣을 때만 켜지고 저절로 꺼진다
function photoButtons(text, fn) {
  const box = el('input', { type: 'checkbox', checked: raw });
  box.onchange = () => { raw = box.checked; };
  return [btn(text, 'plain wide', () => pickPhotos(fn)), btn('파일에서 고르기 (사진 위치 유지)', 'link', () => pickFile('', true, fn)),
    el('label', { className: 'check' }, box, el('span', { textContent: '이번 사진은 원본 그대로 넣기 (용량이 큽니다)' }))];
}

let busy = false;
async function work(fn) {
  if (busy) { toast('앞의 작업을 하는 중입니다. 끝난 뒤에 다시 눌러 주세요.', true); return; }
  busy = true;
  try { await fn(); } catch (e) { toast(explain(e), true); } finally { busy = false; }
}
const addPhotos = (t, files) => work(async () => {
  let ok = 0, bad = 0, full = null;
  const how = raw ? 'raw' : 'fit';
  raw = false;
  for (const f of files) {
    toast(`사진 넣는 중 ${ok + bad + 1} / ${files.length}`);
    try { await savePhoto(t.id, f, how); ok++; } catch (e) { if (e.name === 'QuotaExceededError') { full = e; break; } bad++; }
  }
  await syncThumb(t);
  navigator.storage && navigator.storage.persist && navigator.storage.persist();
  await reload(); await route();
  if (full) toast(`${ok}장을 넣은 뒤 휴대폰 저장 공간이 부족해 멈췄습니다.`, true);
  else if (bad) toast(`${ok}장을 넣었고 ${bad}장은 열지 못했습니다. HEIC 사진이면 JPG로 바꿔 넣어 주세요.`, true);
  else toast(`사진 ${ok}장을 넣었습니다.`);
});

async function showPhoto(t, at) {
  const list = await sortedPhotos(t);
  if (!list.length) { swap('t/' + t.id); return; }
  const v = $('viewer'), strip = $('strip');
  let i = Math.min(at, list.length - 1);
  strip.replaceChildren(...list.map((p, k) => el('img', { src: blobUrl(p.blob), alt: `${t.place} 사진 ${k + 1}`, loading: 'lazy' })));
  const label = () => { $('cap').textContent = `${i + 1} / ${list.length}`; $('cover').hidden = i === 0; };
  strip.onscroll = () => { const n = Math.round(strip.scrollLeft / strip.clientWidth); if (n !== i && list[n]) { i = n; label(); } };
  $('cover').onclick = async () => { t.cover = list[i].id; t.memoEdited = Date.now(); await syncThumb(t); await reload(); toast('대표사진을 바꿨습니다.'); history.back(); };
  const rm = $('remove');
  rm.textContent = '빼기';
  rm.onclick = async () => {
    if (rm.textContent === '빼기') { rm.textContent = '한 번 더 누르면 빠집니다'; return; }
    await db.delPhoto(list[i].id);
    if (t.cover === list[i].id) { t.cover = ''; t.memoEdited = Date.now(); }
    await syncThumb(t); await reload(); toast('앱에서 뺐습니다. 갤러리 사진은 그대로입니다.'); history.back();
  };
  if (!v.open) v.showModal();
  strip.scrollLeft = i * strip.clientWidth;
  label();
}
$('viewerClose').onclick = () => history.back();
$('viewer').addEventListener('cancel', e => { e.preventDefault(); history.back(); });
$('viewer').addEventListener('keydown', e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) $('strip').scrollBy({ left: d * $('strip').clientWidth }); });

/* ---------- 추가와 수정 ---------- */
const COLORS = [[MINT, '민트'], ['#8ec5e8', '하늘'], ['#b9a7e0', '라벤더'], ['#f4a6bd', '분홍'], ['#f7b58c', '살구'], ['#f3d66b', '레몬'], ['#a9d38a', '연두'], ['#d9b99b', '베이지'],
  ['#e5484d', '빨강'], ['#f2792b', '주황'], ['#f5b800', '노랑'], ['#2fa35b', '초록'], ['#0e9aa7', '청록'], ['#2f6fde', '파랑'], ['#7b4fd0', '보라'], ['#d0409b', '자주']];
// 색을 누르지 않으면 ''로 두어 예전 메모가 괜히 바뀌지 않게 한다.
function palette(color, onPick) {
  const own = el('input', { type: 'color', value: color || MINT }), chips = COLORS.map(([c, name]) => {
    const b = btn('', 'swatch', () => set(c));
    b.style.background = c; b.title = name; b.setAttribute('aria-label', name); b.dataset.color = c;
    return b;
  });
  const mine = el('label', { className: 'own' }, own, el('span', { textContent: '직접 고르기' }));
  const mark = () => {
    const c = color || MINT, known = COLORS.some(([x]) => x === c);
    for (const b of chips) b.setAttribute('aria-pressed', b.dataset.color === c);
    mine.classList.toggle('on', !known); own.value = c;
  };
  const set = c => { color = c; mark(); onPick(); };
  own.oninput = () => set(own.value);
  mark();
  const box = el('div', { className: 'field' }, el('span', { textContent: '지도에 칠할 색' }), el('div', { className: 'swatches' }, chips), mine);
  box.setAttribute('role', 'group'); box.setAttribute('aria-label', '지도에 칠할 색');
  return { box, value: () => color };
}
function showForm(t) {
  document.body.className = 'v-form';
  clearMap();
  let pos = t ? t.pos || '' : '', queue = waiting;
  const field = (text, input) => el('label', { className: 'field' }, el('span', { textContent: text }), input);
  const place = el('input', { type: 'text', value: t ? t.place : '', placeholder: '예: 강릉', maxLength: 50, autocomplete: 'off', enterKeyHint: 'next' });
  const start = el('input', { type: 'date', value: t ? t.start : '' }), end = el('input', { type: 'date', value: t ? t.end || '' : '' });
  const look = palette(t ? t.color || '' : '', () => paintAreas());
  const line = el('input', { type: 'text', value: t ? t.line : '', placeholder: '예: 겨울 바다를 보며 걸은 이틀', maxLength: 200 });
  const note = el('textarea', { rows: 5, value: t ? t.note : '' });
  const where = el('div', { className: 'where' }), err = el('p', { className: 'problem', hidden: true }), files = el('p', { className: 'date' });
  where.setAttribute('role', 'status'); err.setAttribute('role', 'alert');
  function showWhere(move) {
    const f = locate(pos, place.value), kids = [], say = (s, c) => el('span', { textContent: s, className: c || '' });
    if (pos && f.pos) kids.push(say(/\d/.test(pos) ? '지도에서 찍은 위치를 씁니다.' : `${pos} 위치를 씁니다.`), btn('지역명으로 다시 찾기', 'link', () => { pos = ''; showWhere(true); }));
    else if (f.pos) kids.push(say('위치를 찾았습니다. 다르면 지도를 누르세요.'));
    else if (f.choices) kids.push(say('어느 곳인가요?'), ...f.choices.map(c => btn(c, 'chip', () => { pos = c; showWhere(true); })));
    else if (place.value.trim()) kids.push(say('위치를 모르는 이름입니다. 지도를 눌러 찍어 주세요.', 'warnmark'));
    else kids.push(say('지역명을 적거나 지도를 누르세요.'));
    where.replaceChildren(...kids);
    map.draft = f.pos || null;
    paintAreas();
    if (move) homeFit(); else map.draw();
  }
  homeFit = () => map.fit(map.draft ? [map.draft] : HOME, 8.5);
  place.oninput = () => showWhere(true);
  const showFiles = () => { files.textContent = queue.length ? `저장하면 사진 ${queue.length}장을 넣습니다.` : ''; };
  const save = el('button', { type: 'submit', className: 'primary', textContent: '저장' });
  const fail = m => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: 'center' }); };
  const f = el('form', { className: 'form', noValidate: true },
    el('h1', { textContent: t ? '여행 수정' : '여행 추가' }), field('어디로 갔나요', place), where,
    el('div', { className: 'two' }, field('시작한 날', start), field('끝난 날 (하루면 비움)', end)),
    look.box, field('한 줄 메모', line), field('자세한 메모', note),
    ...(t ? [] : photoButtons('+ 사진 고르기', l => { queue = queue.concat(l); showFiles(); })), files, err,
    el('div', { className: 'bar' }, save, btn('취소', 'plain', () => { waiting = []; history.length > 1 ? history.back() : swap(''); })));
  f.onsubmit = e => {
    e.preventDefault();
    err.hidden = true;
    const name = place.value.trim().replace(/\s+/g, ' ');
    if (!name) return fail('지역명을 적어 주세요.');
    if (/[\\/:*?"<>|]/.test(name) || name.endsWith('.')) return fail('지역명에서 \\ / : * ? " < > | 와 끝의 마침표는 빼 주세요.');
    if (!start.value) return fail('시작한 날을 골라 주세요.');
    if (end.value && end.value < start.value) return fail('끝난 날이 시작한 날보다 빠릅니다.');
    const n = Object.assign({ id: crypto.randomUUID(), cover: '' }, t, {
      place: name, start: start.value, end: end.value === start.value ? '' : end.value, line: line.value.trim(), note: note.value.trim(), pos, color: look.value(), memoEdited: Date.now(),
    });
    if (daysOf(n).length > 366) return fail('여행 기간이 1년을 넘습니다. 날짜를 확인해 주세요.');
    if (trips.some(o => o.id !== n.id && folderName(o) === folderName(n))) return fail('같은 달에 같은 이름의 여행이 있습니다. 구분할 말을 붙여 주세요. 예: 강릉 두번째');
    work(async () => {
      await db.putTrip(n);
      soon();
      await reload();
      const l = queue; waiting = [];
      swap('t/' + n.id);
      if (l.length) setTimeout(() => addPhotos(n, l)); else toast('저장했습니다.');
    });
  };
  const kids = [f];
  if (t) {
    const box = el('div', { className: 'danger' });
    const idle = () => box.replaceChildren(btn('이 여행 지우기', 'link red', () => box.replaceChildren(
      el('p', { textContent: `'${t.place}' 여행과 앱에 넣은 사진 ${t.count || 0}장을 지울까요? 되돌릴 수 없습니다. 갤러리 사진과 드라이브에 백업한 폴더는 그대로 남습니다.` }),
      el('div', { className: 'bar' }, btn('지우기', 'warn', () => work(async () => { await db.delTrip(t.id); await reload(); swap(''); toast('여행을 지웠습니다.'); })), btn('그대로 두기', 'plain', idle)))));
    idle();
    kids.push(box);
  }
  form = {
    pick(p) { pos = p.map(x => x.toFixed(4)).join(', '); showWhere(false); },
    look: () => ({ id: t ? t.id : '', place: place.value, pos, color: look.value() }),   // 지도에 미리 칠해 볼 모습
  };
  sheet.replaceChildren(...kids);
  sheet.scrollTop = 0;
  showWhere(true); showFiles();
}

/* ---------- 백업 파일 ---------- */
const backup = () => work(async () => {
  toast('백업 파일 만드는 중');
  const b = await makeBackup((i, n) => toast(`백업 파일 만드는 중 ${i} / ${n}`));
  const today = kst(Date.now()).slice(0, 10), u = URL.createObjectURL(b);
  el('a', { href: u, download: `여행기록_${today}.zip` }).click();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
  await db.set('lastBackup', today);
  await route();
  toast('다운로드 폴더에 백업 파일을 저장합니다. 구글 드라이브에도 올려 두세요.');
});
const restore = () => pickFile('application/zip,.zip', false, l => work(async () => {
  const r = await readBackup(l[0], keepPhoto, (i, n) => toast(`불러오는 중 ${i} / ${n}`));
  await finishImport();
  toast(`여행 ${r.added}번을 불러왔습니다.` + (r.kept ? ` 이미 있는 ${r.kept}번은 그대로 두었습니다.` : '') + (r.bad ? ` 사진 ${r.bad}장은 열지 못했습니다.` : ''), r.bad > 0);
}));

async function finishImport() {
  await reload();
  for (const t of trips) if (t.count === undefined) await syncThumb(t);
  await reload(); await route();
}

/* ---------- 구글 드라이브 ---------- */
let queue = Promise.resolve(), soonTimer = 0, lastRun = 0;
const inTurn = fn => (queue = queue.catch(() => {}).then(fn));   // 백업과 불러오기가 겹치지 않게 차례로 한다
const lastDone = n => (n ? n.done || (n.error ? '' : n.at) : '');   // 마지막으로 끝까지 마친 시각
async function noteDrive(error) {
  const at = kst(Date.now()).slice(0, 16).replace('T', ' ');
  await db.set('driveNote', { at, error: error || '', done: error ? lastDone(await db.get('driveNote')) : at });
}
async function driveNote() {
  const n = await db.get('driveNote');
  if (!n) return '아직 드라이브에 백업한 적이 없습니다.';
  return n.error ? `${n.at} 드라이브 백업을 마치지 못했습니다. ${n.error}` : `마지막 드라이브 백업 ${n.at}`;
}

// 목록 위의 한 줄 상태. 예: 마지막 백업 17:48 · 대기 0건
const SHORT = [[/비밀키|SYNC_KEY/, '비밀키 확인'], [/다른 백업이/, '다른 백업 진행 중'], [/연결/, '연결 실패'], [/알 수 없는 답/, '배포 주소 확인'], [/저장 공간|quota/i, '저장 공간 부족']];
let running = false;
async function showState() {
  if (!$('drivestate')) return;
  const c = await db.get('sync'), n = await db.get('driveNote'), parts = [];
  let bad = false;
  if (!ready(c)) parts.push('드라이브 백업 설정 전');
  else {
    const left = await pending(c), done = lastDone(n), today = kst(Date.now()).slice(0, 10);
    bad = !running && !!(n && n.error);
    if (running) parts.push('백업 중');
    if (bad) parts.push('백업 오류: ' + (SHORT.find(([re]) => re.test(n.error)) || [0, '눌러서 확인'])[1]);
    parts.push(!done ? '아직 백업 전' : '마지막 백업 ' + (done.slice(0, 10) === today ? done.slice(11) : `${+done.slice(5, 7)}월 ${+done.slice(8, 10)}일 ${done.slice(11)}`), `대기 ${left}건`);
    if (!navigator.onLine) parts.push('오프라인');
    if (c.auto === false) parts.push('자동 백업 꺼짐');
  }
  const b = $('drivestate');
  if (!b) return;
  b.textContent = parts.join(' · '); b.className = bad ? 'status bad' : 'status'; b.hidden = false;
}
window.addEventListener('offline', showState);

// 드라이브에서 더 나중에 고친 글을 여행에 넣는다. 사용자가 고치는 중이거나 그 사이 바뀌었으면 넣지 않고 다음으로 미룬다.
async function takeText(id, change, same) {
  const t = trips.find(x => x.id === id);
  if (!t || form || $('viewer').open || !same(t)) return null;
  Object.assign(t, change);
  await db.putTrip(t);
  if (change.cover) { t.thumb = (await sortedPhotos(t))[0].thumb; await db.putTrip(t); }
  return t;
}
async function send(c, full, onProgress) {
  running = true; showState();
  try { const r = await push(c, full, takeText, onProgress); await noteDrive(); return r; }
  catch (e) { if (full || navigator.onLine) await noteDrive(explain(e)); throw e; }
  finally { running = false; lastRun = Date.now(); showState(); }
}

// 저장이나 수정이 끝나고 3초 뒤 조용히 맞춘다. 오프라인이거나 설정 전이면 건너뛰고, 다음에 켤 때나 다시 연결될 때 밀린 것을 올린다.
function soon() {
  clearTimeout(soonTimer);
  showState();
  soonTimer = setTimeout(() => {
    if (busy || form) { soon(); return; }
    inTurn(async () => {
      const c = await db.get('sync');
      if (!ready(c) || c.auto === false || !navigator.onLine) return;
      const r = await send(c, false);
      if (!r.took || busy || form || $('viewer').open) return;
      await reload();
      if (/^(t\/.*)?$/.test(location.hash.slice(1))) await keepScroll();
      toast(`드라이브에서 더 나중에 고친 메모 ${r.took}개를 반영했습니다.`);
    }).catch(() => {});
  }, 3000);
}
window.addEventListener('online', soon);
// 앱을 다시 꺼내 볼 때도 PC에서 고친 것이 있는지 본다. 자주 여닫아도 5분에 한 번만 한다.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - lastRun > 300000) soon(); });

async function showDrive() {
  document.body.className = 'v-list';
  mapHome();
  const c = await db.get('sync') || {};
  const field = (text, input) => el('label', { className: 'field' }, el('span', { textContent: text }), input);
  const url = el('input', { type: 'url', value: c.url || '', placeholder: 'https://script.google.com/macros/s/.../exec', autocomplete: 'off', spellcheck: false });
  const key = el('input', { type: 'text', className: 'secret', value: c.key || '', autocomplete: 'off', autocapitalize: 'none', spellcheck: false });
  const auto = el('input', { type: 'checkbox', checked: c.auto !== false });
  const note = el('p', { className: 'date', textContent: await driveNote() }), old = (await db.get('synced') || {}).old;
  const save = async () => {
    const v = { url: url.value.trim(), key: key.value.trim(), auto: auto.checked };
    if (v.url && !goodUrl(v.url)) throw new Error('Apps Script 주소를 확인해 주세요. https://script.google.com/ 으로 시작하고 /exec 로 끝나야 합니다.');
    if (!v.url !== !v.key) throw new Error('Apps Script 주소와 비밀키를 둘 다 넣어 주세요.');
    await db.set('sync', v);
    return v;
  };
  const need = async () => { const v = await save(); if (!ready(v)) throw new Error('Apps Script 주소와 비밀키를 먼저 넣어 주세요.'); return v; };
  auto.onchange = async () => {
    try { await db.set('sync', { ...(await db.get('sync') || {}), auto: auto.checked }); if (auto.checked) soon(); } catch (e) { toast(explain(e), true); }
  };
  const f = el('form', { className: 'form', noValidate: true }, field('Apps Script 주소', url), field('비밀키', key),
    el('button', { type: 'submit', className: 'primary', textContent: '저장하고 연결 확인' }));
  f.onsubmit = e => {
    e.preventDefault();
    work(async () => {
      const v = await save();
      if (!ready(v)) { toast('드라이브 연결을 껐습니다.'); return; }
      toast('연결 확인 중');
      const r = await hello(v);
      if (v.auto) soon();
      toast(`드라이브의 '${r.folder}' 폴더에 연결했습니다.`);
    });
  };
  const sendAll = () => work(async () => {
    const v = await need();
    toast('드라이브에 백업하는 중');
    try {
      const r = await inTurn(() => send(v, true, (i, n) => toast(`드라이브에 백업하는 중 ${i} / ${n}`)));
      if (r.took) await reload();
      const got = r.took ? ` 드라이브에서 더 나중에 고친 메모 ${r.took}개는 휴대폰에 반영했습니다.` : '';
      toast((r.sent ? `드라이브에 백업했습니다. 새로 올린 파일 ${r.sent}개.` + (r.copied ? ` 내용이 달랐던 메모 ${r.copied}개는 드라이브의 _휴지통에 사본을 남겼습니다.` : '') : '드라이브에 모두 백업되어 있습니다.') + got);
    } finally { note.textContent = await driveNote(); }
  });
  const receive = () => work(async () => {
    const v = await need();
    toast('드라이브에서 불러오는 중');
    let r;
    try { r = await inTurn(() => pull(v, keepPhoto, takeText, (i, n) => toast(`드라이브에서 불러오는 중 ${i} / ${n}`))); } finally { await finishImport(); }
    soon();
    toast(`여행 ${r.added}번을 불러왔습니다.` + (r.took ? ` 메모 ${r.took}개를 최신으로 바꿨습니다.` : r.kept ? ` 이미 있는 ${r.kept}번은 휴대폰 쪽이 최신입니다.` : '') + (r.bad ? ` 사진 ${r.bad}장은 열지 못했습니다.` : ''), r.bad > 0);
  });
  sheet.replaceChildren(
    el('div', { className: 'bar' }, btn('← 전체 목록', 'link', () => go(''))),
    el('h1', { textContent: '구글 드라이브 백업' }), note,
    old ? el('p', { className: 'problem', textContent: '드라이브의 Apps Script가 이전 버전입니다. 새 sync.gs로 다시 배포해야 PC에서 고친 메모가 자동으로 들어옵니다.' }) : '',
    el('section', { className: 'tools' }, f),
    el('section', { className: 'tools' }, el('label', { className: 'check' }, auto, el('span', { textContent: '여행을 저장하거나 고칠 때 자동으로 백업' })),
      btn('드라이브에 백업', 'plain wide', sendAll), btn('드라이브에서 불러오기', 'plain wide', receive),
      el('p', { className: 'date', textContent: '메모와 색상은 휴대폰과 드라이브 가운데 나중에 고친 쪽으로 맞추고, 둘 다 고쳤으면 밀린 쪽을 드라이브의 _휴지통에 남깁니다. 사진은 휴대폰에 없는 여행을 불러올 때만 받습니다. 앱에서 여행이나 사진을 지워도 드라이브의 파일은 남습니다. 주소와 비밀키는 이 휴대폰에만 저장합니다.' })));
  sheet.scrollTop = 0;
}

/* ---------- 다른 앱에서 '공유'로 받은 파일 ---------- */
async function takeShared() {
  const box = await caches.open('trip-shared'), pics = [];
  for (const req of await box.keys()) {
    const r = await box.match(req), name = decodeURIComponent(r.headers.get('X-Name') || '');
    const f = new File([await r.blob()], name, { type: r.headers.get('Content-Type'), lastModified: +r.headers.get('X-Time') || Date.now() });
    if (!/json/.test(f.type)) pics.push(f);
    await box.delete(req);
  }
  if (pics.length) {
    waiting = pics;
    document.body.className = 'v-list';
    mapHome();
    sheet.replaceChildren(el('h1', { textContent: `사진 ${pics.length}장을 어디에 넣을까요?` }), photoButtons('', () => {})[2], btn('+ 새 여행으로', 'primary wide', () => swap('new')),
      ...rows(trips, t => { const l = waiting; waiting = []; swap('t/' + t.id); addPhotos(t, l); }), btn('취소', 'plain wide', () => { waiting = []; swap(''); }));
    return;
  }
  swap('');
}

/* ---------- 화면 이동 ---------- */
async function route() {
  const old = urls; urls = [];
  form = null;
  const [k, id, n] = location.hash.slice(1).split('/'), t = trips.find(x => x.id === id);
  if (k !== 'p' && $('viewer').open) { $('viewer').close(); $('strip').replaceChildren(); }
  if (k === 'p' && t) { urls = old; if (!document.body.classList.contains('v-trip')) await showTrip(t); await showPhoto(t, +n || 0); return; }
  if (k === 'new') showForm(null);
  else if (k === 'e' && t) showForm(t);
  else if (k === 't' && t) await showTrip(t);
  else if (k === 'r' && byArea.size && [...byArea.keys()].some(a => a.code === id)) { const [a, l] = [...byArea].find(([x]) => x.code === id); await showList(l, `${a.name} 여행 ${l.length}번`); }
  else if (k === 'shared') await takeShared();
  else if (k === 'drive') await showDrive();
  else await showList();
  setTimeout(() => old.forEach(u => URL.revokeObjectURL(u)), 1000);
  scan();
}

(async () => {
  try {
    await reload();
    shots = await db.get('shots') || {};
    paintAreas();
    setTiles(!!(await db.get('tiles')));
    window.addEventListener('hashchange', () => route().catch(e => toast(explain(e), true)));
    await route();
    soon();
  } catch (e) { toast('저장소를 열지 못했습니다. ' + explain(e), true); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
