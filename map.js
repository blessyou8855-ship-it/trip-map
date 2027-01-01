// 캔버스 지도: 한 손가락 이동, 두 손가락 확대. 자세한 배경 지도는 켰을 때만 받아 온다.
import REGIONS from './regions.js';

const mx = lon => (lon + 180) / 360;
const my = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
const lonOf = x => x * 360 - 180;
const latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
const FONT = '"Pretendard","Malgun Gothic","Noto Sans KR",sans-serif';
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

export class TravelMap {
  constructor(canvas, onTap) {
    this.c = canvas; this.g = canvas.getContext('2d'); this.onTap = onTap;
    this.v = { x: mx(127.8), y: my(36), s: 256 * 2 ** 6 };
    this.pins = []; this.paths = []; this.stops = []; this.draft = null; this.hot = -1; this.trail = [];
    this.seen = new Set(); this.now = []; this.names = [];   // 다녀온 지역, 지금 보는 여행의 지역, 화면에 적은 지역 이름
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
    const all = points === HOME, top = all ? 14 : 44, bottom = all ? 70 : 92, side = all ? 20 : 72;   // 아래쪽 버튼 줄을 비워 둔다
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
    const near = (list, dy, bd = 30) => {
      let best = -1;
      list.forEach((q, i) => { const [a, b] = this.px(q.pos), d = Math.hypot(a - x, b + dy - y); if (d < bd) { bd = d; best = i; } });
      return best;
    };
    const pos = [latOf(this.v.y + (y - this.h / 2) / this.v.s), lonOf(this.v.x + (x - this.w / 2) / this.v.s)], dy = -21 * this.small;
    const tag = this.names.find(n => x >= n[0] - 4 && x <= n[0] + n[2] + 4 && y >= n[1] - 4 && y <= n[1] + n[3] + 4);
    this.onTap({ onPin: near(this.pins, dy, 17), pin: near(this.pins, dy), stop: near(this.stops, 0), pos, area: tag ? tag[4] : areasAt(pos)[0] });
  }

  get small() { return this.v.s < 256 * 2 ** 7.5 ? 0.6 : 1; }   // 전국이 보일 때는 점을 줄여 색칠한 지역이 가려지지 않게 한다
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
      g.globalAlpha = this.useTiles ? 0.45 : 1; g.fillStyle = '#6cc4bc';
      for (const a of this.seen) g.fill(shape.paths.get(a));
      g.globalAlpha = 1;
      line(shape.edge, '#b9c0c3', far ? 0.6 : 1);
      for (const a of this.seen) line(shape.paths.get(a), '#fff', far ? 0.8 : 1.4);
      for (const a of this.now) line(shape.paths.get(a), '#2c8f86', far ? 1.2 : 2);
    });

    const boxes = [];
    const free = (x, y, bw, bh) => {
      if (boxes.some(b => x < b[0] + b[2] && x + bw > b[0] && y < b[1] + b[3] && y + bh > b[1])) return false;
      boxes.push([x, y, bw, bh]); return true;
    };
    const k = this.small, size = k < 1 ? 11 : 13;
    for (const p of this.pins) { const [x, y] = this.px(p.pos); boxes.push([x - 12 * k, y - 36 * k, 24 * k, 36 * k]); }
    for (const s of this.stops) { const [x, y] = this.px(s.pos); boxes.push([x - 13, y - 13, 26, 26]); }
    g.font = `700 ${size + 1}px ${FONT}`;
    for (const p of this.pins) { const [x, y] = this.px(p.pos), tw = g.measureText(p.label).width; p.show = free(x - tw / 2 - 2, y + 2, tw + 4, size + 5); }
    if (k < 1) {   // 독도는 전국 지도에서 점보다 작아 따로 찍어 준다
      const [x, y] = this.px(window.PLACES.독도);
      g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fillStyle = this.seen.has(ULLEUNG) ? '#6cc4bc' : '#ebedee'; g.fill(); g.strokeStyle = '#9aa4a8'; g.lineWidth = 0.8; g.stroke();
    }
    this.names = [];
    if (!this.useTiles) {
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const pinned = new Set(this.pins.filter(p => p.show).map(p => p.label)), here = areasAt([latOf(v.y), lonOf(v.x)])[0];
      // 다녀온 지역부터, 그다음은 넓은 지역부터 적는다. 글자가 들어갈 자리가 없으면 확대했을 때 나온다.
      for (const seen of [true, false]) for (const t of this.tags) {
        if (this.seen.has(t.a) !== seen || pinned.has(t.text)) continue;
        let x = X(t.x), y = Y(t.y) + (t.a === ULLEUNG && k < 1 ? 11 : 0);
        g.font = `${seen ? 700 : 500} ${size}px ${FONT}`;
        const tw = g.measureText(t.text).width;
        if (!seen && tw > t.room * v.s * 2.6) continue;
        if (x < tw / 2 || x > w - tw / 2 || y < 8 || y > h - 8) { if (t.a !== here || t.islet || t.room * v.s < 150) continue; x = w / 2; y = 20; }   // 크게 확대하면 위쪽에 지금 보는 지역을 적는다
        if (!free(x - tw / 2 - 1, y - size / 2 - 1, tw + 2, size + 2)) continue;
        this.names.push([x - tw / 2, y - size / 2, tw, size, t.a]);
        g.fillStyle = seen ? '#123b38' : '#566166'; g.fillText(t.text, x, y);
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

    for (const path of this.paths) {
      if (path.length < 2) continue;
      g.beginPath();
      path.forEach((p, i) => { const [x, y] = this.px(p); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.strokeStyle = '#fff'; g.lineWidth = 8; g.stroke();
      g.strokeStyle = '#1763a6'; g.lineWidth = 4; g.stroke();
    }
    if (this.trail.length) {   // 위치가 있는 사진을 찍은 순서대로 이은 선
      const pts = this.trail.map(p => this.px(p));
      g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.strokeStyle = '#fff'; g.lineWidth = 6; g.stroke();
      g.strokeStyle = '#7a3fa0'; g.lineWidth = 3; g.setLineDash([8, 7]); g.stroke(); g.setLineDash([]);
      for (const [x, y] of pts) { g.beginPath(); g.arc(x, y, 5, 0, 7); g.fillStyle = '#7a3fa0'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
    }
    g.textAlign = 'center'; g.textBaseline = 'middle';
    this.stops.map((s, i) => [s, i]).sort((a, b) => (a[1] === this.hot) - (b[1] === this.hot) || b[1] - a[1]).forEach(([s, i]) => {
      const [x, y] = this.px(s.pos), on = i === this.hot;
      g.beginPath(); g.arc(x, y, on ? 15 : 12, 0, 7);
      g.fillStyle = on ? '#d8432f' : '#17323a'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
      g.fillStyle = '#fff'; g.font = `700 13px ${FONT}`; g.fillText(i + 1, x, y + 1);
    });
    for (const p of this.pins) this.pin(p.pos, '#d8432f', p.show && p.label, p.count, k);
    if (this.draft) this.pin(this.draft, '#17323a');
  }
  pin(pos, color, label, count, k = 1) {
    const g = this.g, [x, y] = this.px(pos);
    g.save(); g.translate(x, y); g.scale(k, k);
    g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(-3, -8, -12, -13, -12, -23); g.arc(0, -23, 12, Math.PI, 0); g.bezierCurveTo(12, -13, 3, -8, 0, 0); g.closePath();
    g.fillStyle = color; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    if (count > 1) { g.font = `700 13px ${FONT}`; g.fillText(count, 0, -22); }
    else { g.beginPath(); g.arc(0, -23, 4.5, 0, 7); g.fill(); }
    if (label) {
      const s = (k < 1 ? 12 : 14) / k, y = (k < 1 ? 9 : 11) / k;
      g.font = `700 ${s}px ${FONT}`; g.lineWidth = 3 / k; g.strokeStyle = '#fff'; g.strokeText(label, 0, y);
      g.fillStyle = '#17323a'; g.fillText(label, 0, y);
    }
    g.restore();
  }
}
