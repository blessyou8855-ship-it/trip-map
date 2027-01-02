import { db, locate, daysOf, dateText, folderName, kst, makeBackup, readBackup, mySpots, setSpot, placeOf } from './store.js';
import { seasonOf } from './seasons.js';
import { goodUrl, ready, hello, push, pull, pending } from './sync.js';
import { readExif, addExif } from './exif.js';
import SPOTS from './spots.js';
import { TravelMap, HOME, MINT, areasAt, spotOf } from './map.js';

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
let trips = [], spots = {}, form = null, waiting = [], kind;   // kind: 지금 보는 화면. 주소의 첫 마디와 같다
let urls = [];
const blobUrl = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
const posOf = t => locate(t.pos, t.place).pos || null;
const colorOf = t => t.color || MINT;
const go = h => { if (location.hash.slice(1) === h) route(); else location.hash = h; };
const swap = h => { history.replaceState(history.state, '', '#' + h); route(); };
// 목록 위에 잠깐 여는 화면(지역 고르기, 지역 시트). 닫으면 열기 전 화면으로 돌아간다.
const SHEETS = ['pick', 'r'];
const open = h => { if (SHEETS.includes(kind) || kind === 'shared') swap(h); else { history.pushState({ over: true }, '', '#' + h); route(); } };
const shut = () => { if (history.state && history.state.over) history.back(); else swap(''); };

async function reload() {
  trips = (await db.trips()).sort((a, b) => b.start.localeCompare(a.start));
  spots = await db.get('spots') || {};
}

/* ---------- 지도 ---------- */
const map = new TravelMap($('map'), hit => {
  if (form) { if (hit.code) form.pick(spotOf(hit.code)); return; }
  if (hit.call) { if (hit.call.to.startsWith('r/')) open(hit.call.to); else go(hit.call.to); return; }
  if (kind === 'drive') return;
  if (hit.code) { view = null; open('r/' + hit.code); } else if (kind === 'r') shut();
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
  map.counts = new Map([...byArea].map(([a, l]) => [a, l.length]));
  map.pick = k === 'r' && spotOf(id) ? spotOf(id).area : null;
  map.now = one ? areasOf(one) : [];
  for (const a of map.now) map.seen.set(a, colorOf(one));
  if (!one) map.calls = k === 'pick' ? [] : homeCalls();   // 지역을 고를 때는 사진이 지역을 가리지 않게 치운다
  map.draw();
}
// 지도 위의 폴라로이드 사진. 지역마다 하나씩 그 지역의 가장 최근 여행 대표사진을 앞에 놓고, 여러 번 갔으면 예전 사진을 두 장까지 뒤에 겹친다.
function homeCalls() {
  const spots = new Map(), cover = t => (t.thumb ? pic(`${t.id} ${t.cover} ${t.count} ${t.thumb.size}`, t.thumb) : { img: null });
  for (const t of trips) {
    const pos = posOf(t) || ((shots && shots[t.id]) || [])[1], a = pos && areasAt(pos)[0], s = spots.get(a || t.id);
    if (s) s.since = t.start;   // 그 지역에 처음 간 날. 사진을 놓는 차례에 쓴다
    else if (pos && t.thumb) spots.set(a || t.id, { pos, color: map.seen.get(a) || colorOf(t), since: t.start, trip: t, pics: [cover(t)], to: 't/' + t.id });
  }
  for (const [a, s] of spots) {
    const l = byArea.get(a) || [];
    if (l.length > 1) { s.to = 'r/' + a.code; s.pics.push(...l.filter(t => t !== s.trip).slice(0, 2).map(cover)); }
  }
  return [...spots.values()];
}
// 정사각형으로 잘라 줄여 둔 사진. 아직 준비되지 않았으면 null을 주고, 준비되면 지도를 다시 그린다.
const cut = new Map(), pic = (key, blob) => ({ key, img: square(key, blob) });
function square(key, blob) {
  if (cut.has(key)) return cut.get(key);
  cut.set(key, null);
  (async () => {
    const img = await createImageBitmap(blob), n = Math.min(img.width, img.height);
    const c = el('canvas', { width: 180, height: 180 }), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, (img.width - n) / 2, (img.height - n) / 2, n, n, 0, 0, 180, 180); img.close();
    cut.set(key, c);
    for (const l of map.calls) for (const p of l.pics) if (p.key === key) p.img = c;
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

function clearMap() { map.draft = null; map.now = []; map.pick = null; map.trail = []; map.calls = []; }
let view = null;   // 지역을 고르던 때의 지도 위치. 여행을 보거나 쓰다가 돌아오면 그대로 되돌린다
function mapHome(stay) {
  clearMap();
  paintAreas();
  homeFit = () => map.fit(HOME);
  if (!stay) homeFit();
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

async function showList(stay) {
  document.body.className = 'v-list';
  const kids = [el('div', { className: 'head' }, el('h1', { textContent: '국내 여행 지도' }),
    el('p', { className: 'date', textContent: `여행 ${trips.length}번, 사진 ${trips.reduce((s, t) => s + (t.count || 0), 0)}장` }),
    Object.assign(btn('', 'status', () => go('drive')), { id: 'drivestate', hidden: true }))];
  if (installEvent) kids.push(btn('홈 화면에 앱으로 설치', 'plain wide', async () => { const e = installEvent; installEvent = null; e.prompt(); await e.userChoice; route(); }));
  kids.push(el('div', { className: 'keep top' }, btn('+ 여행 추가', 'primary wide', () => open('pick'))));
  if (!trips.length) kids.push(el('p', { className: 'empty', textContent: '첫 여행을 넣어 보세요. 지도에서 다녀온 지역을 누르면 됩니다.' }));
  kids.push(...rows(trips, t => go('t/' + t.id)));
  const last = await db.get('lastBackup'), drive = ready(await db.get('sync'));
  kids.push(el('section', { className: 'tools' }, el('h2', { textContent: '기록 관리' }),
    trips.length ? btn('백업 파일 만들기', 'plain wide', backup) : null,
    btn('백업 파일 불러오기', 'plain wide', restore),
    btn('구글 드라이브 백업', 'plain wide', () => go('drive')),
    el('p', { className: 'date', textContent: drive ? await driveNote()
      : '사진과 기록은 이 휴대폰 안에만 있습니다. 앱이나 크롬 데이터를 지우면 함께 사라지니 여행을 넣은 뒤에는 백업해 두세요. ' + (last ? `마지막 백업 ${last}` : '아직 백업한 적이 없습니다.') }),
    el('p', { className: 'date', textContent: '지역 경계: 통계청 SGIS(공공누리 제1유형), 가공 vuski/admdongkor(CC BY 4.0)를 시·군으로 합치고 단순화' })));
  sheet.replaceChildren(...kids);
  sheet.scrollTop = 0;
  showState();
  mapHome(stay);
}

/* ---------- 지역 고르기와 지역 시트 ---------- */
const photosWait = () => (waiting.length ? el('p', { className: 'date', textContent: `지역을 고르면 사진 ${waiting.length}장을 함께 넣습니다.` }) : '');
function showPick(stay) {
  document.body.className = 'v-list v-pick';
  sheet.replaceChildren(el('div', { className: 'bar' }, el('h1', { textContent: '어느 지역을 기록할까요?' }), el('span', { className: 'gap' }), btn('닫기', 'link', shut)),
    el('p', { className: 'line', textContent: '위 지도에서 다녀온 지역을 누르세요.' }),
    el('p', { className: 'date', textContent: '작은 지역은 두 손가락이나 + 버튼으로 지도를 키우면 누르기 쉽습니다.' }), photosWait());
  sheet.scrollTop = 0;
  mapHome(stay);
}
// 지역의 명소 칩. 누르면 그곳을 여행 장소로 적은 여행 추가 화면이 열리고, 직접 더한 것만 × 로 지운다. 지도 위에는 적지 않는다.
function spotBox({ area: { code } }) {
  const base = SPOTS[code] || [], box = el('section', { className: 'spots' });
  box.setAttribute('aria-label', '명소');
  const link = (name, cls) => {
    const b = btn(name, cls, () => go(`new/${code}/${encodeURIComponent(name)}`));
    b.setAttribute('aria-label', `${name}, 여행 추가`);
    return b;
  };
  function draw(adding) {
    const mine = mySpots(spots, code).filter(n => !base.includes(n)), input = el('input', { id: 'spotname', type: 'text', maxLength: 30, placeholder: '명소 이름', autocomplete: 'off', enterKeyHint: 'done' });
    input.setAttribute('aria-label', '더할 명소 이름');
    const plus = btn('+ 추가', 'chip plus', () => { draw(true); $('spotname').focus(); });
    const f = el('form', { className: 'spotform' }, input, el('button', { type: 'submit', className: 'primary', textContent: '추가' }), btn('취소', 'plain', () => draw()));
    f.onsubmit = async e => {
      e.preventDefault();
      const name = input.value.normalize('NFC').trim().replace(/\s+/g, ' ');
      if (!name) { input.focus(); return; }
      if (base.includes(name) || mine.includes(name)) { toast('이미 있는 명소입니다.'); return; }
      await change(name, true);
    };
    const change = async (name, on) => {
      try { spots = await setSpot(code, name, on); draw(); soon(); toast(on ? `'${name}'을(를) 더했습니다.` : `'${name}'을(를) 지웠습니다.`); } catch (e) { toast(explain(e), true); }
    };
    box.replaceChildren(el('div', { className: 'chips' }, base.map(n => link(n, 'chip name')),
      mine.map(n => { const x = btn('×', 'x', () => change(n, false)); x.setAttribute('aria-label', `${n} 지우기`); return el('span', { className: 'chip mine' }, link(n, 'name'), x); }), adding ? null : plus), adding ? f : '',
    el('p', { className: 'date', textContent: '명소를 누르면 그곳으로 여행을 추가합니다.' }));
  }
  draw();
  return box;
}
function showRegion(spot, stay) {
  document.body.className = 'v-list v-region';
  mapHome(stay);
  const l = byArea.get(spot.area) || [], name = el('h1', { textContent: spot.title });
  if (l.length > 1) { const n = el('span', { className: 'gold', textContent: l.length }); n.setAttribute('aria-label', `${l.length}번 방문`); name.append(' ', n); }
  sheet.replaceChildren(el('div', { className: 'bar' }, name, el('span', { className: 'gap' }), btn('닫기', 'link', shut)),
    spotBox(spot), l.length ? '' : el('p', { className: 'date', textContent: '아직 여행 기록이 없습니다.' }), ...rows(l, t => go('t/' + t.id)), photosWait(),
    el('div', { className: 'keep bottom' }, btn('+ 여행 추가', 'primary wide', () => go('new/' + spot.code))));
  sheet.scrollTop = 0;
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
  map.calls = (few.length || !photos.length || !pos ? few : [{ p: photos[0], i: 0 }]).map(({ p, i }) => ({ pos: p.gps || pos, color: colorOf(t), pics: [pic(p.id, p.thumb)], since: i, to: `p/${t.id}/${i}` }));
  const pts = [...map.trail, ...(pos ? [pos] : [])];
  homeFit = () => (map.trail.length ? map.fit(pts, 11) : pos ? map.fit([pos], 9) : map.fit(HOME));
  homeFit();

  const kids = [
    el('div', { className: 'bar' }, btn('← 전체 목록', 'link', () => go('')), el('span', { className: 'gap' }), btn('수정', 'link', () => go('e/' + t.id))),
    el('h1', { textContent: t.place }), el('p', { className: 'date', textContent: dateText(t) }),
    t.line ? el('p', { className: 'line', textContent: t.line }) : null,
    t.places && t.places.length ? el('div', { className: 'chips placelist' }, t.places.map(p => placeChip(p, pos, t.place))) : null,
    t.note ? el('p', { className: 'note', textContent: t.note }) : null,
    pos ? null : el('p', { className: 'problem', textContent: "위치를 찾지 못했습니다. '수정'을 눌러 지도에서 지역을 골라 주세요." }),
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

/* ---------- 여행 장소 ---------- */
// 장소 칩: 이름과 네이버 지도를 여는 작은 버튼, 고치는 화면에서는 지우는 ×까지. 검색어 앞에는 여행 지역을 붙인다.
function placeChip({ name }, pos, place, onRemove) {
  const l = pos ? areasAt(pos) : [], region = l.length === 1 ? spotOf(l[0].code).title : place;
  const a = el('a', { className: 'tomap', href: 'https://map.naver.com/p/search/' + encodeURIComponent(`${region} ${name}`), target: '_blank', rel: 'noopener noreferrer' });
  a.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 9.6a2.6 2.6 0 1 1 0-5.2 2.6 2.6 0 0 1 0 5.2Z"/></svg>지도';
  a.setAttribute('aria-label', `${name}, 네이버 지도에서 찾기`);
  const x = onRemove && btn('×', 'x', onRemove);
  if (x) x.setAttribute('aria-label', `${name} 지우기`);
  return el('span', { className: 'chip mine' }, el('span', { className: 'name', textContent: name }), a, x || null);
}
// 입력칸은 여행 저장과 따로 움직이도록 바깥의 빈 폼(own)에 잇는다. 그래서 엔터를 눌러도 여행이 저장되지 않는다.
function placesField(list, where) {
  const own = el('form', { id: 'placeform', noValidate: true }), chips = el('div', { className: 'chips' }), input = el('input', { id: 'placename', type: 'text', maxLength: 30, placeholder: '명소, 맛집, 매장 이름', autocomplete: 'off', enterKeyHint: 'done' });
  input.setAttribute('aria-label', '더할 장소 이름');
  const add = el('button', { type: 'submit', className: 'primary', textContent: '추가' }), entry = el('div', { className: 'spotform', hidden: true }, input, add, btn('닫기', 'plain', () => { input.value = ''; show(false); }));
  input.setAttribute('form', 'placeform'); add.setAttribute('form', 'placeform');
  const plus = btn('+ 추가', 'chip plus', () => { show(true); input.focus(); });
  const show = on => { entry.hidden = !on; plus.hidden = on; };
  const draw = () => chips.replaceChildren(...list.map(p => placeChip(p, ...where(), () => { list = list.filter(q => q !== p); draw(); })), plus);
  const take = () => {   // 적어 둔 이름을 칩으로 옮긴다. 이미 있으면 false
    const p = placeOf({ name: input.value });
    if (!p.name) return true;
    if (list.some(q => q.name === p.name)) return false;
    list = [...list, p]; input.value = ''; draw();
    return true;
  };
  own.onsubmit = e => { e.preventDefault(); if (!take()) toast('이미 있는 장소입니다.'); input.focus(); };
  const box = el('div', { className: 'field' }, el('span', { textContent: '여행 장소' }), chips, entry);
  box.setAttribute('role', 'group'); box.setAttribute('aria-label', '여행 장소');
  return { box, own, draw, value: () => { take(); return list; } };   // '추가'를 누르지 않고 저장해도 적던 이름을 담는다
}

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
// 여행 기간 하나로 시작일과 종료일을 고르는 달력. 적용을 눌러야 값이 바뀌고 닫힌다.
const spanText = (a, b) => (a ? `${dateText({ start: a, end: b })} (${b && b !== a ? `${daysOf({ start: a, end: b }).length - 1}박 ${daysOf({ start: a, end: b }).length}일` : '당일'})` : '');
function period(start, end) {
  let a = start, b = end, month = '';
  const id = 'cal', head = el('button', { type: 'button', className: 'period' }), box = el('div', { id, className: 'cal', hidden: true });
  const title = el('strong'), grid = el('div', { className: 'days' }), tell = el('p', { className: 'date' });
  title.setAttribute('aria-live', 'polite'); tell.setAttribute('role', 'status'); head.setAttribute('aria-controls', id);
  const use = btn('적용', 'primary', () => { start = a; end = b === a ? '' : b; toggle(false); head.focus(); });
  const turnTo = n => { const d = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1 + n, 1)); month = d.toISOString().slice(0, 7); draw(); };
  const nav = (text, label, n) => { const x = btn(text, 'nav', () => turnTo(n)); x.setAttribute('aria-label', label); return x; };
  function draw() {
    const first = new Date(month + '-01T00:00:00Z'), last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate(), today = kst(Date.now()).slice(0, 10);
    title.textContent = `${+month.slice(0, 4)}년 ${+month.slice(5)}월`;
    grid.replaceChildren(...[...'일월화수목금토'].map(w => el('span', { className: 'wd', textContent: w })), ...Array.from({ length: last }, (_, i) => {
      const day = `${month}-${String(i + 1).padStart(2, '0')}`, z = b || a, x = btn(i + 1, 'day', () => tap(day));
      if (!i) x.style.gridColumnStart = first.getUTCDay() + 1;
      if (a && day >= a && day <= z) x.classList.add('in');
      if (day === a) x.classList.add('from');
      if (day === z) x.classList.add('to');
      if (day === today) x.classList.add('today');
      x.dataset.day = day; x.setAttribute('aria-label', `${+month.slice(5)}월 ${i + 1}일`); x.setAttribute('aria-pressed', x.classList.contains('in'));
      return x;
    }));
    tell.textContent = !a ? '시작한 날을 누르세요.' : !b ? `${a} 시작. 끝난 날을 누르세요. 당일이면 바로 적용하세요.` : spanText(a, b);
    use.disabled = !a;
  }
  // 첫 번째는 시작일, 두 번째는 종료일, 세 번째는 처음부터 다시. 종료일을 더 앞선 날로 누르면 두 날을 바꿔 쓴다.
  function tap(day) {
    if (!a || b) { a = day; b = ''; } else if (day < a) { b = a; a = day; } else b = day;
    draw();
    grid.querySelector(`[data-day="${day}"]`).focus({ preventScroll: true });
  }
  function toggle(on) {
    box.hidden = !on; head.setAttribute('aria-expanded', on);
    head.textContent = spanText(start, end) || '날짜를 고르세요'; head.classList.toggle('none', !start);
    if (!on) return;
    a = start; b = end || start; month = (start || kst(Date.now())).slice(0, 7);
    draw();
    box.scrollIntoView({ block: 'nearest' });
  }
  head.onclick = () => toggle(box.hidden);
  box.append(el('div', { className: 'calbar' }, nav('«', '이전 해', -12), nav('‹', '이전 달', -1), title, nav('›', '다음 달', 1), nav('»', '다음 해', 12)), grid, tell, use);
  toggle(false);
  const label = el('span', { id: 'periodname', textContent: '여행 기간' });
  head.id = 'period'; head.setAttribute('aria-labelledby', 'periodname period');
  return { box: el('div', { className: 'field' }, label, head, box), value: () => ({ start, end }), open: () => toggle(true),
    left: () => !box.hidden && !!a && (a !== start || (b === a ? '' : b) !== end) };   // 골라 놓고 적용을 누르지 않았는지
}
function showForm(t, spot, first) {
  document.body.className = 'v-form';
  clearMap();
  const at = s => s.pos.map(x => x.toFixed(4)).join(', ');
  let place = t ? t.place : spot.name, pos = t ? t.pos || '' : at(spot), queue = waiting;
  const field = (text, input) => el('label', { className: 'field' }, el('span', { textContent: text }), input);
  const when = period(t ? t.start : '', t ? t.end || '' : '');
  const look = palette(t ? t.color || '' : '', () => paintAreas());
  const line = el('input', { type: 'text', value: t ? t.line : '', placeholder: '예: ' + seasonOf(Date.now()).tip, maxLength: 200 });
  const places = placesField(t ? t.places || [] : first ? [placeOf({ name: first })] : [], () => [locate(pos, place).pos, place]);
  const note = el('textarea', { rows: 5, value: t ? t.note : '' });
  const where = el('div', { className: 'where' }), err = el('p', { className: 'problem', hidden: true }), files = el('p', { className: 'date' });
  where.setAttribute('role', 'status'); err.setAttribute('role', 'alert');
  function showWhere(move) {
    const p = locate(pos, place).pos, l = p ? areasAt(p) : [], full = l.length === 1 ? spotOf(l[0].code).title : '';
    where.replaceChildren(el('strong', { textContent: place }), full && !full.includes(place) ? el('span', { textContent: full }) : '',
      el('span', { className: p ? 'hint' : 'hint warnmark', textContent: p ? '지역을 바꾸려면 지도에서 누르세요.' : '지도에서 다녀온 지역을 눌러 주세요.' }));
    map.draft = p || null;
    places.draw();   // 지역이 바뀌면 지도 검색어도 바뀐다
    paintAreas();
    if (move) homeFit(); else map.draw();
  }
  homeFit = () => map.fit(map.draft ? [map.draft] : HOME, 8.5);
  const showFiles = () => { files.textContent = queue.length ? `저장하면 사진 ${queue.length}장을 넣습니다.` : ''; };
  const save = el('button', { type: 'submit', className: 'primary', textContent: '저장' });
  const fail = m => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: 'center' }); };
  const f = el('form', { className: 'form', noValidate: true },
    el('h1', { textContent: t ? '여행 수정' : '여행 추가' }), where,
    look.box, when.box, places.box, field('한 줄 메모', line), field('자세한 메모', note),
    ...(t ? [] : photoButtons('+ 사진 고르기', l => { queue = queue.concat(l); showFiles(); })), files, err,
    el('div', { className: 'bar' }, save, btn('취소', 'plain', () => { waiting = []; history.length > 1 ? history.back() : swap(''); })));
  f.onsubmit = e => {
    e.preventDefault();
    err.hidden = true;
    if (!locate(pos, place).pos && !t) return fail('지도에서 다녀온 지역을 눌러 주세요.');
    if (when.left()) return fail("달력에서 고른 날짜를 쓰려면 '적용'을 눌러 주세요.");
    const { start, end } = when.value();
    if (!start) { when.open(); return fail('여행 기간을 골라 주세요.'); }
    // 드라이브 폴더 이름(연-월_지역)이 겹치지 않게, 같은 달에 같은 곳을 또 갔으면 이름 뒤에 번호를 붙인다.
    let name = place;
    for (let k = 2; trips.some(o => o.id !== (t && t.id) && folderName(o) === folderName({ place: name, start })); k++) name = `${place} ${k}`;
    const went = places.value();
    const n = Object.assign({ id: crypto.randomUUID(), cover: '' }, t, {
      place: name, start, end, line: line.value.trim(), note: note.value.trim(), pos, color: look.value(), places: went.length || (t && t.places) ? went : undefined, memoEdited: Date.now(),
    });
    if (daysOf(n).length > 366) return fail('여행 기간이 1년을 넘습니다. 날짜를 확인해 주세요.');
    work(async () => {
      await db.putTrip(n);
      soon();
      await reload();
      const l = queue; waiting = [];
      swap('t/' + n.id);
      if (l.length) setTimeout(() => addPhotos(n, l)); else toast('저장했습니다.');
    });
  };
  const kids = [f, places.own];
  if (t) {
    const box = el('div', { className: 'danger' });
    const idle = () => box.replaceChildren(btn('이 여행 지우기', 'link red', () => box.replaceChildren(
      el('p', { textContent: `'${t.place}' 여행과 앱에 넣은 사진 ${t.count || 0}장을 지울까요? 되돌릴 수 없습니다. 갤러리 사진과 드라이브에 백업한 폴더는 그대로 남습니다.` }),
      el('div', { className: 'bar' }, btn('지우기', 'warn', () => work(async () => { await db.delTrip(t.id); await reload(); swap(''); toast('여행을 지웠습니다.'); })), btn('그대로 두기', 'plain', idle)))));
    idle();
    kids.push(box);
  }
  form = {
    pick(s) {
      const was = locate(pos, place).pos, l = was ? areasAt(was) : [];
      if (l.length === 1 && l[0] === s.area && s.code !== 'dokdo') return;   // 같은 지역이면 적어 둔 이름과 자세한 위치를 그대로 둔다
      const named = locate('', place), old = named.pos || named.choices;   // '외할머니 댁'처럼 지역명이 아닌 이름은 바꾸지 않는다
      if (!t || (old && !place.includes(s.area.short))) place = s.name;
      pos = at(s); showWhere(false);
    },
    look: () => ({ id: t ? t.id : '', place, pos, color: look.value() }),   // 지도에 미리 칠해 볼 모습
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
      if (!(r.took || r.spots) || busy || form || $('viewer').open) return;
      await reload();
      if (/^([tr]\/.*)?$/.test(location.hash.slice(1)) && !$('spotname')) await keepScroll();   // 명소 이름을 적는 중이면 지우지 않는다
      if (r.took) toast(`드라이브에서 더 나중에 고친 메모 ${r.took}개를 반영했습니다.`);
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
      if (r.took || r.spots) await reload();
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
      el('p', { className: 'date', textContent: '메모와 색상, 직접 더한 명소는 휴대폰과 드라이브 가운데 나중에 고친 쪽으로 맞추고, 둘 다 고쳤으면 밀린 쪽을 드라이브의 _휴지통에 남깁니다. 사진은 휴대폰에 없는 여행을 불러올 때만 받습니다. 앱에서 여행이나 사진을 지워도 드라이브의 파일은 남습니다. 주소와 비밀키는 이 휴대폰에만 저장합니다.' })));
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
    sheet.replaceChildren(el('h1', { textContent: `사진 ${pics.length}장을 어디에 넣을까요?` }), photoButtons('', () => {})[2], btn('+ 새 여행으로', 'primary wide', () => swap('pick')),
      ...rows(trips, t => { const l = waiting; waiting = []; swap('t/' + t.id); addPhotos(t, l); }), btn('취소', 'plain wide', () => { waiting = []; swap(''); }));
    return;
  }
  swap('');
}

/* ---------- 화면 이동 ---------- */
async function route() {
  const old = urls; urls = [];
  form = null;
  const [k, id, n] = location.hash.slice(1).split('/'), t = trips.find(x => x.id === id), flat = x => x === '' || SHEETS.includes(x), before = kind;
  if (flat(before) && !flat(k)) view = map.view;
  const back = flat(k) && k && !flat(before) && view, stay = flat(k) && before !== undefined && (flat(before) || k === 'r');
  kind = k;
  if (!['pick', 'r', 'new', 'shared'].includes(k)) waiting = [];
  if (k !== 'p' && $('viewer').open) { $('viewer').close(); $('strip').replaceChildren(); }
  if (k === 'p' && t) { urls = old; if (!document.body.classList.contains('v-trip')) await showTrip(t); await showPhoto(t, +n || 0); return; }
  if (k === 'new') { if (spotOf(id)) { let first = ''; try { first = decodeURIComponent(n || '').slice(0, 30); } catch (e) { /* 깨진 주소 */ } showForm(null, spotOf(id), first); } else { swap('pick'); return; } }
  else if (k === 'e' && t) showForm(t);
  else if (k === 't' && t) await showTrip(t);
  else if (k === 'r' && spotOf(id)) showRegion(spotOf(id), stay);
  else if (k === 'pick') showPick(stay);
  else if (k === 'shared') await takeShared();
  else if (k === 'drive') await showDrive();
  else await showList(stay);
  if (back) map.view = back;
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
