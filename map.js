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

const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const dark = c => `rgb(${rgb(c).map(x => Math.round(x * 0.62)).join(' ')})`;

// 원형 사진을 세로 한 줄에 놓는다. 이어진 지역과 가까운 높이를 고르되 위아래 차례를 지켜 선이 엇갈리지 않게 한다.
// avoid(y)는 그 높이에 놓을 때의 벌점. 다 놓을 자리가 없으면 null
const STEP = 4;
function column(list, top, bottom, size, avoid) {
  const gap = Math.ceil((size + 8) / STEP), m = Math.floor((bottom - top - size) / STEP) + 1;
  if (m < 1 || (list.length - 1) * gap >= m) return null;
  const ys = Array.from({ length: m }, (_, j) => top + size / 2 + j * STEP), from = [];
  let cost = null;
  for (const c of list) {
    const now = [], back = [];
    for (let j = 0, best = Infinity, at = -1; j < m; j++) {
      if (cost && j >= gap && cost[j - gap] < best) { best = cost[j - gap]; at = j - gap; }
      now.push((cost ? best : 0) + (ys[j] - c.y) ** 2 + avoid(ys[j])); back.push(at);
    }
    cost = now; from.push(back);
  }
  let j = cost.indexOf(Math.min(...cost));
  const out = [];
  for (let i = list.length - 1; i >= 0; i--) { out[i] = ys[j]; j = from[i][j]; }
  return out;
}

export class TravelMap {
  constructor(canvas, onTap) {
    this.c = canvas; this.g = canvas.getContext('2d'); this.onTap = onTap;
    this.v = { x: mx(127.8), y: my(36), s: 256 * 2 ** 6 };
    this.draft = null; this.trail = [];
    this.seen = new Map(); this.now = []; this.names = [];   // 다녀온 지역과 그 색, 지금 보는 여행의 지역, 화면에 적은 지역 이름
    this.calls = []; this.rounds = [];   // 지도 둘레의 원형 사진 { pos, color, img, count, to }, 그 가운데 화면에 놓은 것
    this.tiles = new Map(); this.useTiles = false;
    const taken = new Set([...AREAS.map(a => a.short), '울릉', '제주도', '경기광주', '강원고성', '경남고성', '강화도', '거제도', '독도']);
    this.spots = Object.entries(window.PLACES).filter(([n]) => !taken.has(n)).map(([n, p]) => [n, mx(p[1]), my(p[0])]);
    this.tags = [...AREAS.map(a => ({ a, text: a.short, x: mx(a.at[1]), y: my(a.at[0]), room: a.room })),
      { a: ULLEUNG, text: '독도', x: mx(window.PLACES.독도[1]), y: my(window.PLACES.독도[0]), room: 1, islet: true }].sort((p, q) => q.room - p.room);
    this.ptr = new Map(); this.moved = false;
    canvas.addEventListener('pointerdown', e => this.down(e));
    canvas.addEventListener('pointermove', e => this.move(e));
    canvas.addEventListener('pointerup', e => this.up(e));
    canvas.addEventListener('pointercancel', e => { this.ptr.delete(e.pointerId); this.moved = true; });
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
    if (!had || this.moved || this.ptr.size) return;
    const r = this.c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const call = this.rounds.find(c => Math.hypot(c.cx - x, c.cy - y) <= c.r + 3);
    const pos = [latOf(this.v.y + (y - this.h / 2) / this.v.s), lonOf(this.v.x + (x - this.w / 2) / this.v.s)];
    const tag = this.names.find(n => x >= n[0] - 4 && x <= n[0] + n[2] + 4 && y >= n[1] - 4 && y <= n[1] + n[3] + 4);
    this.onTap({ call, pos, area: tag ? tag[4] : areasAt(pos)[0] });
  }

  // 원형 사진의 자리: 지도 왼쪽과 오른쪽 가장자리에 나누어 놓는다. 앞에 있는 것일수록 먼저 자리를 얻는다.
  place() {
    const { w, h, v } = this, far = v.s < 256 * 2 ** 7.5, top = 8, bottom = h - 80, X = lon => (mx(lon) - v.x) * v.s + w / 2;
    const all = this.calls.map(c => { const [x, y] = this.px(c.pos); return { ...c, x, y }; }).filter(c => c.x > 4 && c.x < w - 4 && c.y > 4 && c.y < h - 20);
    const islets = far ? [[37.5, 130.87], [37.24, 131.87]].map(p => this.px(p)) : [];
    const mid = far ? X(127.7) : w / 2;
    for (let n = Math.min(all.length, 24); n > 0; n--) {
      const list = all.slice(0, n).sort((a, b) => a.x - b.x);
      for (const size of h < 300 ? [44, 38] : [58, 50, 44]) {
        // 넓은 화면에서는 사진을 육지 가까이에 두어 선이 너무 길어지지 않게 한다.
        const edge = size / 2 + 7, xl = far ? Math.max(edge, X(125.9) - 80) : edge, xr = far ? Math.min(w - edge, X(129.7) + 110) : w - edge;
        const half = (bottom - top) / 2, bend = (y, right) => { const t = (y - top - half) / half; return far ? t * t * (!right && t > 0 ? 6 : 26) : 0; };
        const xAt = (y, right) => (right ? xr - bend(y, true) : xl + bend(y, false));
        const avoid = right => y => {
          const x = xAt(y, right);
          return islets.reduce((s, [a, b]) => s + (Math.abs(a - x) < size / 2 + 20 && Math.abs(b + 5 - y) < size / 2 + 14 ? 1e6 : 0), 0)
            + list.reduce((s, c) => s + (Math.hypot(c.x - x, c.y - y) < size / 2 + 9 ? 1e5 : 0), 0);
        };
        const first = list.filter(c => c.x < mid).length;
        for (const cut of [0, -1, 1, -2, 2, -3, 3, -4, 4].map(k => first + k)) {   // 한쪽이 꽉 차면 가운데에 가까운 것부터 반대쪽으로 넘긴다
          if (cut < 0 || cut > n) continue;
          const sides = [list.slice(0, cut), list.slice(cut)].map(l => l.sort((a, b) => a.y - b.y));
          const ys = sides.map((l, i) => (l.length ? column(l, top, bottom, size, avoid(!!i)) : []));
          if (ys[0] && ys[1]) return sides.flatMap((l, i) => l.map((c, k) => ({ ...c, cx: xAt(ys[i][k], !!i), cy: ys[i][k], r: size / 2 })));
        }
      }
    }
    return [];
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

    const boxes = [];
    const free = (x, y, bw, bh) => {
      if (boxes.some(b => x < b[0] + b[2] && x + bw > b[0] && y < b[1] + b[3] && y + bh > b[1])) return false;
      boxes.push([x, y, bw, bh]); return true;
    };
    const size = far ? 11 : 13;
    this.rounds = this.place();
    for (const c of this.rounds) boxes.push([c.cx - c.r - 3, c.cy - c.r - 3, c.r * 2 + 6, c.r * 2 + 6], [c.x - 4, c.y - 4, 8, 8]);
    if (far) {   // 독도는 전국 지도에서 점보다 작아 따로 찍어 준다
      const [x, y] = this.px(window.PLACES.독도);
      g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fillStyle = this.seen.get(ULLEUNG) || '#ebedee'; g.fill(); g.strokeStyle = '#9aa4a8'; g.lineWidth = 0.8; g.stroke();
    }
    for (const c of this.rounds) this.lead(c);
    this.names = [];
    if (!this.useTiles) {
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const here = areasAt([latOf(v.y), lonOf(v.x)])[0];
      // 다녀온 지역부터, 그다음은 넓은 지역부터 적는다. 글자가 들어갈 자리가 없으면 확대했을 때 나온다.
      for (const seen of [true, false]) for (const t of this.tags) {
        if (this.seen.has(t.a) !== seen) continue;
        let x = X(t.x), y = Y(t.y) + (t.a === ULLEUNG && far ? 11 : 0);
        g.font = `${seen ? 700 : 500} ${size}px ${FONT}`;
        const tw = g.measureText(t.text).width;
        if (!seen && tw > t.room * v.s * 2.6) continue;
        if (x < tw / 2 || x > w - tw / 2 || y < 8 || y > h - 8) { if (t.a !== here || t.islet || t.room * v.s < 150) continue; x = w / 2; y = 20; }   // 크게 확대하면 위쪽에 지금 보는 지역을 적는다
        // 다녀온 지역의 이름은 이은 점과 겹치거나 색칠한 곳을 덮을 만큼 지역이 작으면 위아래로 비켜 적는다.
        const q0 = t.room * v.s + size / 2 + 3, small = tw > t.room * v.s * 2.6;
        const dy = (!seen || t.a === ULLEUNG ? [0] : small ? [q0, -q0, q0 + 7, -q0 - 7, 0] : [0, 11, -11, 18, -18]).find(q => free(x - tw / 2 - 1, y + q - size / 2 - 1, tw + 2, size + 2));
        if (dy === undefined) continue;
        y += dy;
        this.names.push([x - tw / 2, y - size / 2, tw, size, t.a]);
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
    }

    if (this.trail.length) {   // 위치가 있는 사진을 찍은 순서대로 이은 선
      const pts = this.trail.map(p => this.px(p));
      g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.strokeStyle = '#fff'; g.lineWidth = 6; g.stroke();
      g.strokeStyle = '#7a3fa0'; g.lineWidth = 3; g.setLineDash([8, 7]); g.stroke(); g.setLineDash([]);
      for (const [x, y] of pts) { g.beginPath(); g.arc(x, y, 5, 0, 7); g.fillStyle = '#7a3fa0'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
    }
    for (const c of this.rounds) this.round(c);
    if (this.draft) { const [x, y] = this.px(this.draft); this.dot(x, y, 6, '#17323a'); }
  }
  dot(x, y, r, color) { const g = this.g; g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = color; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
  // 지역의 작은 점에서 원형 사진까지 이은 곡선 점선. 지역 이름을 가리지 않게 이름보다 먼저 그린다.
  lead({ x, y, cx, cy, r, color }) {
    const g = this.g, ex = cx + (Math.sign(x - cx) || 1) * (r + 3), dx = ex - x, bow = Math.abs(cy - y) < 24 ? -16 : 0;
    const curve = () => { g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x + dx * 0.45, y + bow, x + dx * 0.5, cy + bow, ex, cy); };
    curve(); g.strokeStyle = 'rgb(255 255 255 / .9)'; g.lineWidth = 4; g.stroke();
    curve(); g.strokeStyle = dark(color); g.lineWidth = 1.8; g.setLineDash([0.1, 5]); g.stroke(); g.setLineDash([]);
    this.dot(x, y, 3.5, dark(color));
  }
  // 흰 테두리의 동그란 사진. 같은 지역의 여행이 여럿이면 횟수를 붙인다.
  round({ x, cx, cy, r, img, count }) {
    const g = this.g, side = Math.sign(x - cx) || 1;
    g.save();
    g.shadowColor = 'rgb(23 50 58 / .35)'; g.shadowBlur = 8 * (devicePixelRatio || 1); g.shadowOffsetY = 2 * (devicePixelRatio || 1);
    g.beginPath(); g.arc(cx, cy, r + 3, 0, 7); g.fillStyle = '#fff'; g.fill(); g.shadowColor = 'transparent';
    g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fillStyle = '#e8f0f2'; g.fill();
    if (img) { g.save(); g.clip(); g.drawImage(img, cx - r, cy - r, r * 2, r * 2); g.restore(); }
    if (count > 1) {
      const bx = cx + side * r * 0.72, by = cy - r * 0.72;
      this.dot(bx, by, 9, '#17323a');
      g.fillStyle = '#fff'; g.font = `700 11px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(count, bx, by + 0.5);
    }
    g.restore();
  }
}
