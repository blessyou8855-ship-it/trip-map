// 캔버스 지도: 한 손가락 이동, 두 손가락 확대. 자세한 배경 지도는 켰을 때만 받아 온다.
import REGIONS from './regions.js';

const mx = lon => (lon + 180) / 360;
const my = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
const lonOf = x => x * 360 - 180;
const latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
const FONT = '"Pretendard","Malgun Gothic","Noto Sans KR",sans-serif';
export const MINT = '#6cc4bc';   // 색을 고르지 않은 여행의 색
export const HOME = [[38.6, 124.6], [33.1, 131.95]];   // 백령도부터 독도까지

/* ---------- 시·군 경계 ---------- */
// 경로는 지도 한가운데를 원점으로 K배 키워 둔다. 그래야 크게 확대해도 선이 떨리지 않는다.
const CX = mx(127.8), CY = my(36), K = 2 ** 16;
const NEAR = 0.07 / 360;   // 단순화한 해안선 바로 밖(약 7km)은 가장 가까운 지역으로 본다
const SHORT = { 47940: '울릉도' };
const { AREAS, FINE, ROUGH } = (() => {
  const { scale: [sx, sy], translate: [tx, ty] } = REGIONS;
  const arcs = REGIONS.arcs.map(s => {
    const n = s.split(' ').map(Number), out = [];
    for (let i = 0, x = 0, y = 0; i < n.length; i += 2) { x += n[i]; y += n[i + 1]; out.push([mx(x * sx + tx), my(y * sy + ty)]); }
    return out;
  });
  const trace = (path, pts) => pts.forEach((p, i) => path[i ? 'lineTo' : 'moveTo']((p[0] - CX) * K, (p[1] - CY) * K));
  const areas = REGIONS.regions.map(([code, name, rings, lat, lon, room]) => {
    const pts = rings.map(ring => ring.flatMap((a, i) => {
      const l = a < 0 ? [...arcs[~a]].reverse() : arcs[a];
      return i ? l.slice(1) : l;
    }));
    const xs = pts.flat().map(p => p[0]), ys = pts.flat().map(p => p[1]);
    const least = l => l.reduce((a, b) => Math.min(a, b)), most = l => l.reduce((a, b) => Math.max(a, b));
    return { code, name, short: SHORT[code] || name.slice(0, -1), at: [lat, lon], room: room / 360, rings: pts, arcs: rings, box: [least(xs), least(ys), most(xs), most(ys)] };
  });
  // 전국이 보일 때는 화면 1픽셀보다 촘촘한 점을 빼고 그려 손가락을 따라 부드럽게 움직이게 한다.
  const build = gap => {
    const slim = arcs.map(a => {
      const out = [a[0]];
      for (const p of a.slice(1, -1)) { const q = out[out.length - 1]; if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= gap) out.push(p); }
      return [...out, a[a.length - 1]];
    });
    const land = new Path2D(), edge = new Path2D();
    const paths = new Map(areas.map(o => {
      const path = new Path2D();
      for (const ring of o.arcs) { trace(path, ring.flatMap((a, i) => { const l = a < 0 ? [...slim[~a]].reverse() : slim[a]; return i ? l.slice(1) : l; })); path.closePath(); }
      land.addPath(path);
      return [o, path];
    }));
    slim.forEach(a => trace(edge, a));
    return { land, edge, paths };
  };
  return { AREAS: areas, FINE: build(0), ROUGH: build(0.008 / 360) };
})();
// '제주도'는 한 점이 아니라 섬 전체(제주시와 서귀포시)를 방문한 것으로 본다.
const JEJU = AREAS.filter(a => a.code.startsWith('50'));
const ULLEUNG = AREAS.find(a => a.code === '47940');

export function areasAt([lat, lon]) {
  const [jy, jx] = window.PLACES.제주도;
  if (lat === jy && lon === jx) return JEJU;
  const x = mx(lon), y = my(lat);
  let best = null, bd = NEAR;
  for (const a of AREAS) {
    const [x0, y0, x1, y1] = a.box;
    if (x < x0 - NEAR || x > x1 + NEAR || y < y0 - NEAR || y > y1 + NEAR) continue;
    let inside = false;
    for (const r of a.rings) for (let i = 1; i < r.length; i++) {
      const [ax, ay] = r[i - 1], [bx, by] = r[i], dx = bx - ax, dy = by - ay;
      if (ay > y !== by > y && x < ax + dx * (y - ay) / dy) inside = !inside;
      const k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(ax + k * dx - x, ay + k * dy - y);
      if (d < bd) { bd = d; best = a; }
    }
    if (inside) return [a];
  }
  return best ? [best] : [];
}

// 지도에서 고른 자리. 같은 이름의 시·군은 도를 붙여 구분하고, 독도는 울릉군 안의 자리로 따로 둔다.
const TITLE = { 12200: '광주광역시', 41610: '경기 광주시', 51820: '강원 고성군', 48820: '경남 고성군' };
const NAME = { 41610: '경기광주', 51820: '강원고성', 48820: '경남고성' };
export function spotOf(code) {
  if (code === 'dokdo') return { code, area: ULLEUNG, title: '울릉군 독도', name: '독도', pos: window.PLACES.독도 };
  const a = AREAS.find(x => x.code === code);
  return a && { code, area: a, title: TITLE[code] || a.name, name: NAME[code] || a.short, pos: a.at };
}

const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const dark = c => `rgb(${rgb(c).map(x => Math.round(x * 0.62)).join(' ')})`;

// 두 선분이 엇갈리는지, 선분이 네모 [왼쪽, 위, 오른쪽, 아래]를 지나는지
const turn = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0;
const cross = (a, b) => turn(a[0], a[1], b[0], b[1], b[2], b[3]) !== turn(a[2], a[3], b[0], b[1], b[2], b[3]) && turn(a[0], a[1], a[2], a[3], b[0], b[1]) !== turn(a[0], a[1], a[2], a[3], b[2], b[3]);
const within = (x, y, r, m = 0) => x > r[0] - m && x < r[2] + m && y > r[1] - m && y < r[3] + m;
const through = (l, r) => { for (let i = 0; i <= 8; i++) if (within(l[0] + (l[2] - l[0]) * i / 8, l[1] + (l[3] - l[1]) * i / 8, r, 2)) return true; return false; };
const overlap = (a, b, m) => a[0] < b[2] + m && a[2] > b[0] - m && a[1] < b[3] + m && a[3] > b[1] - m;
// 점에서 네모까지의 거리
const apart = (x, y, r) => Math.hypot(Math.max(r[0] - x, 0, x - r[2]), Math.max(r[1] - y, 0, y - r[3]));

export class TravelMap {
  constructor(canvas, onTap) {
    this.c = canvas; this.g = canvas.getContext('2d'); this.onTap = onTap;
    this.v = { x: mx(127.8), y: my(36), s: 256 * 2 ** 6 };
    this.draft = null; this.trail = [];
    this.seen = new Map(); this.now = []; this.names = [];   // 다녀온 지역과 그 색, 지금 보는 여행의 지역, 화면에 적은 지역 이름
    this.pick = null; this.counts = new Map();   // 눌러서 고른 지역, 지역마다 다녀온 횟수
    this.rest = [];   // 놓을 자리가 없어 점만 찍는 사진
    this.calls = []; this.rounds = [];   // 폴라로이드 사진 { pos, color, pics: [{ img }], since, to }, 그 가운데 화면에 놓은 것
    this.tiles = new Map(); this.useTiles = false;
    const taken = new Set([...AREAS.map(a => a.short), '울릉', '제주도', '경기광주', '강원고성', '경남고성', '강화도', '거제도', '독도']);
    this.spots = Object.entries(window.PLACES).filter(([n]) => !taken.has(n)).map(([n, p]) => [n, mx(p[1]), my(p[0])]);
    this.tags = [...AREAS.map(a => ({ a, text: a.short, x: mx(a.at[1]), y: my(a.at[0]), room: a.room })),
      { a: ULLEUNG, text: '독도', x: mx(window.PLACES.독도[1]), y: my(window.PLACES.독도[0]), room: 1, islet: true }].sort((p, q) => q.room - p.room);
    this.ptr = new Map(); this.moved = false;
    canvas.addEventListener('pointerdown', e => this.down(e));
    canvas.addEventListener('pointermove', e => this.move(e));
    canvas.addEventListener('pointerup', e => this.up(e));
    canvas.addEventListener('pointercancel', e => { this.ptr.delete(e.pointerId); this.moved = true; this.draw(); });
    canvas.addEventListener('wheel', e => { e.preventDefault(); const r = canvas.getBoundingClientRect(); this.zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    new ResizeObserver(() => this.resize()).observe(canvas);
  }
  resize() {
    const w = this.c.clientWidth, h = this.c.clientHeight, d = devicePixelRatio || 1;
    if (!w || !h || (w === this.w && h === this.h)) return;
    this.w = w; this.h = h;
    this.c.width = Math.round(w * d); this.c.height = Math.round(h * d);
    if (this.last) this.fit(...this.last); else this.draw();
  }
  fit(points, maxZoom = 16) {
    this.last = [points, maxZoom];
    if (!this.w || !points.length) return;
    const xs = points.map(p => mx(p[1])), ys = points.map(p => my(p[0]));
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const all = points === HOME, top = all ? 14 : 44, bottom = all ? 70 : 92, side = all ? 20 : this.calls.length ? 168 : 72;   // 아래쪽 버튼 줄을 비워 둔다
    const s = Math.min((this.w - side) / Math.max(x1 - x0, 1e-9), Math.max(60, this.h - top - bottom) / Math.max(y1 - y0, 1e-9), 256 * 2 ** maxZoom);
    this.v = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 + (bottom - top) / 2 / s, s };
    this.draw();
  }
  center(p, z = 15) { this.last = null; this.v = { x: mx(p[1]), y: my(p[0]), s: Math.max(this.v.s, 256 * 2 ** z) }; this.draw(); }
  get view() { return [{ ...this.v }, this.last]; }
  set view([v, last]) { this.v = { ...v }; this.last = last; this.draw(); }
  px(p) { return [(mx(p[1]) - this.v.x) * this.v.s + this.w / 2, (my(p[0]) - this.v.y) * this.v.s + this.h / 2]; }
  zoom(f, x = this.w / 2, y = this.h / 2) {
    const v = this.v, s = Math.min(256 * 2 ** 18, Math.max(256 * 2 ** 4.5, v.s * f));
    v.x += (x - this.w / 2) * (1 / v.s - 1 / s); v.y += (y - this.h / 2) * (1 / v.s - 1 / s); v.s = s;
    this.last = null; this.draw();
  }

  down(e) {
    this.c.setPointerCapture(e.pointerId);
    if (!this.ptr.size) this.moved = false;
    this.ptr.set(e.pointerId, [e.clientX, e.clientY]);
    this.from = [e.clientX, e.clientY];
    if (this.ptr.size > 1) this.moved = true;
  }
  move(e) {
    const o = this.ptr.get(e.pointerId);
    if (!o) return;
    if (!this.moved && Math.hypot(e.clientX - this.from[0], e.clientY - this.from[1]) < 8) return;
    this.moved = true;
    const n = [e.clientX, e.clientY];
    if (this.ptr.size === 1) {
      this.v.x -= (n[0] - o[0]) / this.v.s; this.v.y -= (n[1] - o[1]) / this.v.s; this.last = null;
      this.draw();
    } else if (this.ptr.size === 2) {
      const other = [...this.ptr].find(([id]) => id !== e.pointerId)[1], r = this.c.getBoundingClientRect();
      const d0 = Math.hypot(o[0] - other[0], o[1] - other[1]), d1 = Math.hypot(n[0] - other[0], n[1] - other[1]);
      this.v.x -= (n[0] - o[0]) / 2 / this.v.s; this.v.y -= (n[1] - o[1]) / 2 / this.v.s;
      this.zoom(d1 / Math.max(d0, 1), (n[0] + other[0]) / 2 - r.left, (n[1] + other[1]) / 2 - r.top);
    }
    this.ptr.set(e.pointerId, n);
  }
  up(e) {
    const had = this.ptr.delete(e.pointerId);
    if (!this.ptr.size) this.draw();   // 움직이기를 마치면 사진 자리를 다시 잡는다
    if (!had || this.moved || this.ptr.size) return;
    const r = this.c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const call = this.rounds.find(c => within(x, y, c.box, 3)) || this.rest.find(c => c.to.startsWith('p/') && Math.hypot(c.x - x, c.y - y) < 16);
    const pos = [latOf(this.v.y + (y - this.h / 2) / this.v.s), lonOf(this.v.x + (x - this.w / 2) / this.v.s)];
    const tag = this.names.find(n => x >= n[0] - 4 && x <= n[0] + n[2] + 4 && y >= n[1] - 4 && y <= n[1] + n[3] + 4);
    const area = tag ? tag[4] : areasAt(pos)[0], islet = tag ? tag[5] : area === ULLEUNG && pos[1] > 131.4;
    this.onTap({ call, pos, code: islet ? 'dokdo' : area && area.code });
  }

  // 폴라로이드의 자리. 육지와 섬은 절대 덮지 않고 바다와 여백에만 놓는다. 먼저 간 곳부터 가장 가까운 자리를 얻으므로 나중에 간 곳일수록 바깥으로 밀려난다.
  // 지도를 끄는 동안에는 잡아 둔 자리 그대로 따라다니고, 두 손가락으로 키우는 동안에는 땅을 덮지 않게 잠시 감춘다. 손을 떼면 다시 잡는다.
  place() {
    const { w, h, v } = this, all = this.calls.map(c => { const [x, y] = this.px(c.pos); return { ...c, x, y }; });
    const put = (c, [dx, dy, size]) => { const cx = c.x + dx, cy = c.y + dy, a = size / 2 + 4, b = size / 2 + 8; return { ...c, cx, cy, size, box: [cx - a, cy - b, cx + a, cy + b] }; };
    const key = [v.x, v.y, v.s, w, h].join(), same = this.seats && this.seats.calls === this.calls;
    if (!same || (!this.ptr.size && this.seats.key !== key)) {
      const list = all.filter(c => c.x > 4 && c.x < w - 4 && c.y > 4 && c.y < h - 20).slice(0, 24), at = new Map();
      if (list.length) {
        const marks = this.marks(), land = this.land(), sizes = h < 300 ? [44, 38] : [60, 52, 44];
        let best = null;
        for (const size of sizes) {   // 작게 하면 훨씬 가까이 놓을 수 있을 때만 작은 사진을 쓴다
          const spots = this.sea(size, land, marks);
          let n = list.length, got = null;
          if (spots.length) do got = this.seat(list.slice(0, n), spots); while (!got && !best && size === sizes[sizes.length - 1] && --n > 0);
          const score = got && got.total + (sizes[0] - size) * n * 1.2;
          if (got && (!best || score < best.score)) best = { got, size, score };
        }
        if (best) for (const [c, x, y] of best.got) at.set(c.to, [x - c.x, y - c.y, best.size]);
      }
      this.seats = { calls: this.calls, key, s: v.s, at };
    }
    const { at, s } = this.seats, on = c => at.has(c.to) && s === v.s;
    this.rest = all.filter(c => !on(c));
    return all.filter(on).map(c => put(c, at.get(c.to)));
  }
  // 바다 쪽으로 나온 지역 이름처럼 사진이 되도록 덮지 않아야 할 자리와 그 벌점
  marks() {
    const { w, h, v } = this, far = v.s < 256 * 2 ** 7.5, out = [];
    for (const t of this.tags) {
      if (!this.seen.has(t.a) && !(far && t.a === ULLEUNG)) continue;
      const x = (t.x - v.x) * v.s + w / 2, r = t.room * v.s, half = t.text.length * 6 + 4 + (this.counts.get(t.a) > 1 ? 9 : 0);
      const y = (t.y - v.y) * v.s + h / 2 + (t.a === ULLEUNG ? 11 : half * 2 > r * 2.6 ? r + 9 : 0);
      if (x > -40 && x < w + 40 && y > -20 && y < h + 20) out.push([x - half, y - 11, x + half, y + 11, t.a === ULLEUNG ? 400 : 20]);
    }
    return out;
  }
  // 네모 안에 땅이 한 점이라도 있는지 알려 주는 함수. 화면의 땅을 절반 크기로 그려 칸마다 합을 적어 둔다.
  land() {
    const { w, h, v } = this, W = Math.ceil(w / 2), H = Math.ceil(h / 2), z = v.s / K / 2, c = this.mask || (this.mask = document.createElement('canvas'));
    c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true }), [ix, iy] = this.px(window.PLACES.독도);
    g.fillRect(ix / 2 - 3, iy / 2 - 3, 6, 6);
    g.setTransform(z, 0, 0, z, ((CX - v.x) * v.s + w / 2) / 2, ((CY - v.y) * v.s + h / 2) / 2);
    const { land, edge } = v.s < 256 * 2 ** 7.5 ? ROUGH : FINE;
    g.fill(land); g.lineWidth = 1 / z; g.stroke(edge);   // 점처럼 작은 섬도 빠지지 않게 테두리까지 찍는다
    const px = g.getImageData(0, 0, W, H).data, sum = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) for (let x = 0, row = 0; x < W; x++) { row += px[(y * W + x) * 4 + 3] > 8 ? 1 : 0; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row; }
    const X = x => Math.max(0, Math.min(W, x)), Y = y => Math.max(0, Math.min(H, y));
    return ([l, t, r, b], m) => {
      const x0 = X(Math.floor((l - m) / 2)), x1 = X(Math.ceil((r + m) / 2)), y0 = Y(Math.floor((t - m) / 2)) * (W + 1), y1 = Y(Math.ceil((b + m) / 2)) * (W + 1);
      return sum[y1 + x1] - sum[y0 + x1] - sum[y1 + x0] + sum[y0 + x0] > 0;
    };
  }
  // 사진을 놓을 수 있는 자리 전부 [x, y, 네모, 벌점]. 벌점은 해안에서 떨어진 거리와 덮는 이름
  sea(size, land, marks) {
    const { w, h } = this, a = size / 2 + 4, b = size / 2 + 8, step = Math.max(4, Math.round(w / 110)), out = [];
    for (let y = b + 6; y <= h - 78 - b; y += step) for (let x = a + 6; x <= w - a - 6; x += step) {   // 아래쪽 버튼 줄은 비워 둔다
      const r = [x - a, y - b, x + a, y + b];
      if (land(r, 3)) continue;
      const gap = [8, 14, 22, 34, 50, 70].find(m => land(r, m)) || 90;
      out.push([x, y, r, gap * 0.5 + marks.reduce((s, o) => s + (overlap(r, o, 1) ? o[4] : 0), 0)]);
    }
    return out;
  }
  // 먼저 간 곳부터 하나씩, 점에서 가깝고 해안에 붙은 자리에 놓는다. 선이 서로 엇갈리거나 사진 밑으로 지나가는 자리는 뒤로 미룬다. 한 장이라도 못 놓으면 null
  seat(list, spots) {
    const done = [], tangle = (p, q) => (through(p[4], q[3]) ? 90 : 0) + (cross(p[4], q[4]) ? 60 : 0) + (through(q[4], p[3]) ? 90 : 0);
    for (const c of [...list].sort((p, q) => (p.since < q.since ? -1 : p.since > q.since ? 1 : 0))) {
      let best = null, bc = Infinity;
      for (const [x, y, r, more] of spots) {
        let cost = more + apart(c.x, c.y, r);
        if (cost >= bc || done.some(o => overlap(r, o[3], 7))) continue;
        const l = [c.x, c.y, x, y];
        for (const o of done) cost += tangle([0, 0, 0, r, l], o);
        if (cost < bc) { bc = cost; best = [c, x, y, r, l, more]; }
      }
      if (!best) return null;
      done.push(best);
    }
    const sum = l => l.reduce((s, p, i) => s + p[5] + apart(p[0].x, p[0].y, p[3]) + l.slice(0, i).reduce((t, q) => t + tangle(p, q), 0), 0);
    done.total = sum(done);
    // 둘의 자리를 바꿔 선이 뚜렷하게 짧아지거나 풀리면 그렇게 한다. 조금 나아지는 정도면 먼저 간 곳의 자리를 지킨다.
    const sit = (p, q) => [p[0], q[1], q[2], q[3], [p[0].x, p[0].y, q[1], q[2]], q[5]];
    for (let round = 0, moved = true; moved && round < 4; round++) {
      moved = false;
      for (let i = 1; i < done.length; i++) for (let j = 0; j < i; j++) {
        const next = [...done]; next[i] = sit(done[i], done[j]); next[j] = sit(done[j], done[i]);
        const total = sum(next);
        if (total < done.total - 30) { done[i] = next[i]; done[j] = next[j]; done.total = total; moved = true; }
      }
    }
    return done;
  }
  draw() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }
  tile(z, x, y) {
    const k = `${z}/${x}/${y}`;
    let t = this.tiles.get(k);
    if (t) { this.tiles.delete(k); this.tiles.set(k, t); return t; }
    t = new Image();
    t.onload = () => this.draw();
    t.src = `https://tile.openstreetmap.org/${k}.png`;
    this.tiles.set(k, t);
    if (this.tiles.size > 160) this.tiles.delete(this.tiles.keys().next().value);
    return t;
  }
  paint() {
    if (!this.w) return;
    const { g, v, w, h } = this, d = devicePixelRatio || 1;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    const X = x => (x - v.x) * v.s + w / 2, Y = y => (y - v.y) * v.s + h / 2;
    g.lineJoin = g.lineCap = 'round';
    const zoomed = v.s / K, far = v.s < 256 * 2 ** 7.5, shape = far ? ROUGH : FINE;
    const onLand = fn => { g.save(); g.setTransform(d * zoomed, 0, 0, d * zoomed, d * X(CX), d * Y(CY)); fn(); g.restore(); };
    const line = (path, color, width) => { g.strokeStyle = color; g.lineWidth = width / zoomed; g.stroke(path); };
    onLand(() => { g.fillStyle = '#ebedee'; g.fill(shape.land); });

    if (this.useTiles) {
      const z = Math.max(6, Math.min(18, Math.round(Math.log2(v.s / 256)))), n = 2 ** z, sz = v.s / n;
      const x0 = Math.floor((v.x - w / 2 / v.s) * n), x1 = Math.floor((v.x + w / 2 / v.s) * n);
      const y0 = Math.floor((v.y - h / 2 / v.s) * n), y1 = Math.floor((v.y + h / 2 / v.s) * n);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 80) for (let x = x0; x <= x1; x++) for (let y = Math.max(0, y0); y <= Math.min(n - 1, y1); y++) {
        const t = this.tile(z, x, y);
        if (t.complete && t.naturalWidth) g.drawImage(t, X(x / n), Y(y / n), sz + 0.5, sz + 0.5);
      }
    }

    // 길이 보일 만큼 확대한 배경 지도 위에서는 단순화한 경계가 실제와 어긋나 보이므로 그리지 않는다.
    if (!this.useTiles || v.s < 256 * 2 ** 13) onLand(() => {
      g.globalAlpha = this.useTiles ? 0.45 : 1;
      for (const [a, c] of this.seen) { g.fillStyle = c; g.fill(shape.paths.get(a)); }
      g.globalAlpha = 1;
      line(shape.edge, '#b9c0c3', far ? 0.6 : 1);
      for (const a of this.seen.keys()) line(shape.paths.get(a), '#fff', far ? 0.8 : 1.4);
      for (const a of this.now) line(shape.paths.get(a), dark(this.seen.get(a) || MINT), far ? 1.2 : 2);
    });
    if (this.pick) onLand(() => {   // 눌러서 고른 지역: 밝은 채움, 흰 둘레, 진한 테두리
      const path = shape.paths.get(this.pick);
      g.globalAlpha = this.useTiles ? 0.45 : 1;
      if (!this.seen.has(this.pick)) { g.fillStyle = '#b5dbe6'; g.fill(path); }
      g.globalAlpha = 1;
      line(path, '#fff', 6.5); line(path, '#17323a', 2.8);
      g.globalAlpha = this.useTiles ? 0.25 : 1; g.fillStyle = this.seen.get(this.pick) || '#b5dbe6'; g.fill(path);   // 테두리 안쪽 절반은 다시 채워 작은 섬과 도시도 색이 보이게 한다
      g.globalAlpha = 1; line(path, '#17323a', 1.6);
    });

    const boxes = [];
    const free = (x, y, bw, bh) => {
      if (boxes.some(b => x < b[0] + b[2] && x + bw > b[0] && y < b[1] + b[3] && y + bh > b[1])) return false;
      boxes.push([x, y, bw, bh]); return true;
    };
    const size = far ? 11 : 13;
    this.rounds = this.place();
    for (const { x, y, box: [l, t, r, b] } of this.rounds) boxes.push([l - 2, t - 2, r - l + 4, b - t + 4], [x - 4, y - 4, 8, 8]);
    if (this.draft) { const [x, y] = this.px(this.draft); boxes.push([x - 8, y - 8, 16, 16]); }
    if (far) {   // 독도는 전국 지도에서 점보다 작아 따로 찍어 준다
      const [x, y] = this.px(window.PLACES.독도);
      g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fillStyle = this.seen.get(ULLEUNG) || '#ebedee'; g.fill(); g.strokeStyle = '#9aa4a8'; g.lineWidth = 0.8; g.stroke();
    }
    for (const { x, y, color } of this.rest) { boxes.push([x - 4, y - 4, 8, 8]); this.dot(x, y, 3.5, dark(color)); }
    for (const c of this.rounds) this.lead(c);
    this.names = [];
    if (!this.useTiles) {
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const here = areasAt([latOf(v.y), lonOf(v.x)])[0];
      const rivals = this.tags.filter(t => this.seen.has(t.a) || t.a === this.pick).map(t => [X(t.x), Y(t.y), t]);
      // 고른 지역, 여러 번 간 지역, 다녀온 지역, 그다음은 넓은 지역부터 적는다. 글자가 들어갈 자리가 없으면 확대했을 때 나온다.
      for (const rank of [0, 1, 2, 3]) for (const t of this.tags) {
        if ((t.a === this.pick ? 0 : this.counts.get(t.a) > 1 && !t.islet ? 1 : this.seen.has(t.a) ? 2 : 3) !== rank) continue;
        const seen = rank < 3, times = t.islet ? 0 : this.counts.get(t.a) || 0;
        let x = X(t.x), y = Y(t.y) + (t.a === ULLEUNG && far ? 11 : 0);
        g.font = `${seen ? 700 : 500} ${size}px ${FONT}`;
        const word = g.measureText(t.text).width, tw = word + (times > 1 ? size + 8 : 0);   // 두 번 이상 간 곳은 이름 옆에 금빛 숫자를 붙인다
        if (!seen && tw > t.room * v.s * 2.6) continue;
        if (x < tw / 2 || x > w - tw / 2 || y < 8 || y > h - 8) { if (t.a !== here || t.islet || t.room * v.s < 150) continue; x = w / 2; y = 20; }   // 크게 확대하면 위쪽에 지금 보는 지역을 적는다
        // 다녀온 지역의 이름은 이은 점과 겹치거나 색칠한 곳을 덮을 만큼 지역이 작으면 위아래로 비켜 적는다.
        const q0 = t.room * v.s + size / 2 + 3, small = tw > t.room * v.s * 2.6;
        const side = tw / 2 + Math.min(t.room * v.s, 12) + 2, ways = (!seen || t.a === ULLEUNG ? [0] : small ? [q0, -q0, q0 + 7, -q0 - 7, 0] : [0, 11, -11, 18, -18]).map(q => [0, q]);
        if (seen && t.a !== ULLEUNG) ways.push([-side, 0], [side, 0], [-side, 12], [side, 12], [-side, -12], [side, -12], [0, 26], [0, -26]);
        // 다녀온 다른 지역에 더 가까운 자리는 그 지역의 이름처럼 보이므로 마지막에만 쓴다.
        const mine = ([p, q]) => rivals.every(o => o[2] === t || Math.hypot(p, q) < 0.7 * Math.hypot(x + p - o[0], y + q - o[1]));
        const way = (rank < 3 ? [...ways.filter(mine), ...ways.filter(k => !mine(k))] : ways).find(([p, q]) => x + p > tw / 2 && x + p < w - tw / 2 && free(x + p - tw / 2 - 1, y + q - size / 2 - 1, tw + 2, size + 2));
        if (!way) continue;
        x += way[0]; y += way[1];
        this.names.push([x - tw / 2, y - size / 2, tw, size, t.a, t.islet]);
        if (times > 1) { this.badge(x + tw / 2 - size / 2 - 2, y - 0.5, size / 2 + 2.5, times); x -= (tw - word) / 2; }
        if (seen) { g.lineWidth = 3; g.strokeStyle = '#fff'; g.strokeText(t.text, x, y); }
        g.fillStyle = seen ? '#17323a' : '#566166';
        g.fillText(t.text, x, y);
      }
      if (v.s > 256 * 2 ** 9) {
        g.font = `12px ${FONT}`; g.textAlign = 'left';
        for (const [n, a, b] of this.spots) {
          const x = X(a), y = Y(b);
          if (x < -40 || x > w || y < 0 || y > h || !free(x - 4, y - 9, g.measureText(n).width + 14, 18)) continue;
          g.fillStyle = '#7d8a8f'; g.beginPath(); g.arc(x, y, 2, 0, 7); g.fill();
          g.fillStyle = '#566166'; g.fillText(n, x + 6, y);
        }
      }
    } else for (const t of this.tags) if (!t.islet && this.counts.get(t.a) > 1) this.badge(X(t.x), Y(t.y) - 16, 10, this.counts.get(t.a));

    if (this.trail.length) {   // 위치가 있는 사진을 찍은 순서대로 이은 선
      const pts = this.trail.map(p => this.px(p));
      g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.strokeStyle = '#fff'; g.lineWidth = 6; g.stroke();
      g.strokeStyle = '#7a3fa0'; g.lineWidth = 3; g.setLineDash([8, 7]); g.stroke(); g.setLineDash([]);
      for (const [x, y] of pts) { g.beginPath(); g.arc(x, y, 5, 0, 7); g.fillStyle = '#7a3fa0'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
    }
    for (const c of this.rounds) this.photo(c);
    if (this.draft) { const [x, y] = this.px(this.draft); this.dot(x, y, 6, '#17323a'); }
  }
  dot(x, y, r, color) { const g = this.g; g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = color; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
  // 지역의 작은 점에서 사진까지 이은 곡선 점선. 지역 이름을 가리지 않게 이름보다 먼저 그린다.
  lead({ x, y, cx, cy, color }) {
    const g = this.g, dx = cx - x, dy = cy - y, bow = dx < 0 ? 0.2 : -0.2;
    const curve = () => { g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + dx / 2 - dy * bow, y + dy / 2 + dx * bow, cx, cy); };
    curve(); g.strokeStyle = 'rgb(255 255 255 / .9)'; g.lineWidth = 4; g.stroke();
    curve(); g.strokeStyle = dark(color); g.lineWidth = 2; g.setLineDash([0.1, 4.6]); g.stroke(); g.setLineDash([]);
    this.dot(x, y, 3.5, dark(color));
  }
  // 폴라로이드 사진. 여러 번 간 곳은 예전 사진을 뒤에 비스듬히 겹친다.
  photo({ cx, cy, size, pics }) {
    const g = this.g, d = devicePixelRatio || 1, a = size / 2;
    pics.map((p, i) => [p, [0, 0.17, -0.14][i]]).reverse().forEach(([p, tilt]) => {
      g.save();
      g.translate(cx, cy); g.rotate(tilt);
      g.shadowColor = 'rgb(23 50 58 / .32)'; g.shadowBlur = 7 * d; g.shadowOffsetY = 2 * d;
      g.fillStyle = '#fff'; g.fillRect(-a - 4, -a - 8, size + 8, size + 16); g.shadowColor = 'transparent';
      g.strokeStyle = '#d5dcde'; g.lineWidth = 0.6; g.strokeRect(-a - 4, -a - 8, size + 8, size + 16);
      g.fillStyle = '#e3eaec'; g.fillRect(-a, -a - 4, size, size);
      if (p.img) g.drawImage(p.img, -a, -a - 4, size, size);
      g.restore();
    });
  }
  // 여러 번 간 지역의 금빛 숫자
  badge(x, y, r, n) {
    const g = this.g, d = devicePixelRatio || 1, gold = g.createRadialGradient(x - r * 0.35, y - r * 0.5, r * 0.1, x, y, r * 1.05);
    for (const [at, c] of [[0, '#fff9dc'], [0.35, '#f8da7c'], [0.75, '#dba632'], [1, '#a87312']]) gold.addColorStop(at, c);
    g.save();
    g.shadowColor = 'rgb(84 54 0 / .45)'; g.shadowBlur = 3 * d; g.shadowOffsetY = 1.2 * d;
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = gold; g.fill(); g.shadowColor = 'transparent';
    g.strokeStyle = '#94620d'; g.lineWidth = 0.7; g.stroke();
    g.beginPath(); g.arc(x, y, r - 1.3, Math.PI * 1.12, Math.PI * 1.88); g.strokeStyle = 'rgb(255 255 255 / .85)'; g.lineWidth = 1; g.stroke();
    g.font = `800 ${r * (n > 9 ? 1.1 : 1.4)}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = 'rgb(255 255 255 / .6)'; g.fillText(n, x, y + 1.3);
    g.fillStyle = '#432900'; g.fillText(n, x, y + 0.6);
    g.restore();
  }
}
