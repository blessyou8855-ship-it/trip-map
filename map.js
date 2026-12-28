// 캔버스 지도: 한 손가락 이동, 두 손가락 확대. 자세한 배경 지도는 켰을 때만 받아 온다.
const mx = lon => (lon + 180) / 360;
const my = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
const lonOf = x => x * 360 - 180;
const latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
const FONT = '"Pretendard","Malgun Gothic","Noto Sans KR",sans-serif';
const BIG = ['서울', '강릉', '대전', '안동', '대구', '전주', '광주', '부산', '목포', '제주', '울릉도'];
export const HOME = [[38.6, 126.0], [33.1, 129.6]];

export class TravelMap {
  constructor(canvas, onTap) {
    this.c = canvas; this.g = canvas.getContext('2d'); this.onTap = onTap;
    this.v = { x: mx(127.8), y: my(36), s: 256 * 2 ** 6 };
    this.pins = []; this.paths = []; this.stops = []; this.draft = null; this.hot = -1;
    this.tiles = new Map(); this.useTiles = false;
    this.land = window.OUTLINE.map(l => l.trim().split(/\s+/).map(p => { const [o, a] = p.split(','); return [mx(+o), my(+a)]; }));
    this.names = Object.entries(window.PLACES).map(([n, p]) => [n, mx(p[1]), my(p[0]), BIG.includes(n)]).sort((a, b) => b[3] - a[3]);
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
    const top = 44, bottom = 92;   // 아래쪽 버튼 줄을 비워 둔다
    const s = Math.min((this.w - 72) / Math.max(x1 - x0, 1e-9), Math.max(60, this.h - top - bottom) / Math.max(y1 - y0, 1e-9), 256 * 2 ** maxZoom);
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
    const near = (list, dy) => {
      let best = -1, bd = 30;
      list.forEach((q, i) => { const [a, b] = this.px(q.pos), d = Math.hypot(a - x, b + dy - y); if (d < bd) { bd = d; best = i; } });
      return best;
    };
    this.onTap({
      pin: near(this.pins, -20), stop: near(this.stops, 0),
      pos: [latOf(this.v.y + (y - this.h / 2) / this.v.s), lonOf(this.v.x + (x - this.w / 2) / this.v.s)],
    });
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
    g.fillStyle = '#d3e4ea'; g.fillRect(0, 0, w, h);
    const X = x => (x - v.x) * v.s + w / 2, Y = y => (y - v.y) * v.s + h / 2;
    g.lineJoin = g.lineCap = 'round';
    g.beginPath();
    for (const poly of this.land) { poly.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.closePath(); }
    g.fillStyle = '#f7faf6'; g.fill(); g.strokeStyle = '#8fb0b5'; g.lineWidth = 1.2; g.stroke();

    if (this.useTiles) {
      const z = Math.max(6, Math.min(18, Math.round(Math.log2(v.s / 256)))), n = 2 ** z, sz = v.s / n;
      const x0 = Math.floor((v.x - w / 2 / v.s) * n), x1 = Math.floor((v.x + w / 2 / v.s) * n);
      const y0 = Math.floor((v.y - h / 2 / v.s) * n), y1 = Math.floor((v.y + h / 2 / v.s) * n);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 80) for (let x = x0; x <= x1; x++) for (let y = Math.max(0, y0); y <= Math.min(n - 1, y1); y++) {
        const t = this.tile(z, x, y);
        if (t.complete && t.naturalWidth) g.drawImage(t, X(x / n), Y(y / n), sz + 0.5, sz + 0.5);
      }
    }

    const boxes = [];
    const free = (x, y, bw, bh) => {
      if (boxes.some(b => x < b[0] + b[2] && x + bw > b[0] && y < b[1] + b[3] && y + bh > b[1])) return false;
      boxes.push([x, y, bw, bh]); return true;
    };
    for (const p of this.pins) { const [x, y] = this.px(p.pos); boxes.push([x - 26, y - 36, 52, 56]); }
    if (!this.useTiles) {
      const deep = v.s > 256 * 2 ** 7.4;
      g.font = `12px ${FONT}`; g.textAlign = 'left'; g.textBaseline = 'middle';
      for (const [n, a, b, big] of this.names) {
        if (!big && !deep) continue;
        const x = X(a), y = Y(b);
        if (x < -40 || x > w || y < 0 || y > h) continue;
        const tw = g.measureText(n).width;
        if (!free(x - 4, y - 9, tw + 14, 18)) continue;
        g.fillStyle = '#8ba3aa'; g.beginPath(); g.arc(x, y, 2, 0, 7); g.fill();
        g.fillStyle = '#5b757d'; g.fillText(n, x + 6, y);
      }
    }

    for (const path of this.paths) {
      if (path.length < 2) continue;
      g.beginPath();
      path.forEach((p, i) => { const [x, y] = this.px(p); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.strokeStyle = '#fff'; g.lineWidth = 8; g.stroke();
      g.strokeStyle = '#1763a6'; g.lineWidth = 4; g.stroke();
    }
    g.textAlign = 'center'; g.textBaseline = 'middle';
    this.stops.map((s, i) => [s, i]).sort((a, b) => (a[1] === this.hot) - (b[1] === this.hot) || b[1] - a[1]).forEach(([s, i]) => {
      const [x, y] = this.px(s.pos), on = i === this.hot;
      g.beginPath(); g.arc(x, y, on ? 15 : 12, 0, 7);
      g.fillStyle = on ? '#d8432f' : '#17323a'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
      g.fillStyle = '#fff'; g.font = `700 13px ${FONT}`; g.fillText(i + 1, x, y + 1);
    });
    for (const p of this.pins) this.pin(p.pos, '#d8432f', p.label, p.count);
    if (this.draft) this.pin(this.draft, '#17323a');
  }
  pin(pos, color, label, count) {
    const g = this.g, [x, y] = this.px(pos);
    g.save(); g.translate(x, y);
    g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(-3, -8, -12, -13, -12, -23); g.arc(0, -23, 12, Math.PI, 0); g.bezierCurveTo(12, -13, 3, -8, 0, 0); g.closePath();
    g.fillStyle = color; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    if (count > 1) { g.font = `700 13px ${FONT}`; g.fillText(count, 0, -22); }
    else { g.beginPath(); g.arc(0, -23, 4.5, 0, 7); g.fill(); }
    if (label) {
      g.font = `700 14px ${FONT}`; g.lineWidth = 4; g.strokeStyle = '#f7faf6'; g.strokeText(label, 0, 11);
      g.fillStyle = '#17323a'; g.fillText(label, 0, 11);
    }
    g.restore();
  }
}
