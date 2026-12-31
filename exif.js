// 사진 속 촬영 시각과 GPS를 읽고, 줄인 사진에 그 두 가지만 다시 적어 넣는다.
const NONE = { at: 0, gps: null };
const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

export async function readExif(file) {
  try {
    const buf = await file.slice(0, 262144).arrayBuffer(), v = new DataView(buf);
    if (v.getUint16(0) !== 0xffd8) return NONE;
    for (let p = 2; p + 10 < v.byteLength && v.getUint8(p) === 0xff && v.getUint8(p + 1) !== 0xda; p += 2 + v.getUint16(p + 2)) {
      if (v.getUint8(p + 1) === 0xe1 && v.getUint32(p + 4) === 0x45786966) return readTiff(new DataView(buf, p + 10));
    }
  } catch (e) { /* 깨진 정보는 없는 것으로 본다 */ }
  return NONE;
}

function readTiff(v) {
  const le = v.getUint16(0) === 0x4949;
  const ifd = at => {
    const out = new Map();
    for (let i = 0, n = v.getUint16(at, le); i < n; i++) {
      const p = at + 2 + i * 12, type = v.getUint16(p + 2, le), count = v.getUint32(p + 4, le);
      out.set(v.getUint16(p, le), { count, at: (SIZE[type] || 1) * count > 4 ? v.getUint32(p + 8, le) : p + 8 });
    }
    return out;
  };
  const text = e => { let s = ''; for (let i = 0; e && i < e.count && i < 40; i++) s += String.fromCharCode(v.getUint8(e.at + i)); return s.replace(/\0.*$/, '').trim(); };
  const degrees = e => [0, 1, 2].reduce((s, i) => { const a = v.getUint32(e.at + i * 8, le), b = v.getUint32(e.at + i * 8 + 4, le); return s + (b ? a / b : 0) / 60 ** i; }, 0);
  const top = ifd(v.getUint32(4, le)), sub = tag => { try { return top.has(tag) ? ifd(v.getUint32(top.get(tag).at, le)) : new Map(); } catch (e) { return new Map(); } };
  const shot = sub(0x8769), place = sub(0x8825);
  const m = text(shot.get(0x9003) || shot.get(0x9004)).match(/^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)/), zone = text(shot.get(0x9011));
  const at = m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}${/^[+-]\d\d:\d\d$/.test(zone) ? zone : '+09:00'}`) : 0;
  let gps = null;
  if (place.has(2) && place.has(4)) {
    const lat = degrees(place.get(2)) * (text(place.get(1)) === 'S' ? -1 : 1), lon = degrees(place.get(4)) * (text(place.get(3)) === 'W' ? -1 : 1);
    if ((lat || lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) gps = [+lat.toFixed(6), +lon.toFixed(6)];
  }
  return { at: at || 0, gps };
}

export function addExif(jpeg, { at, gps }) {
  if (!at && !gps) return jpeg;
  const v = new DataView(new ArrayBuffer(600));
  // 값이 문자열이면 글자, 숫자면 다른 표의 위치, 배열이면 분수로 적는다.
  const put = (pos, list) => {
    let data = pos + 2 + list.length * 12 + 4;
    v.setUint16(pos, list.length);
    list.forEach(([tag, value], i) => {
      const p = pos + 2 + i * 12, str = typeof value === 'string';
      v.setUint16(p, tag);
      if (typeof value === 'number') { v.setUint16(p + 2, 4); v.setUint32(p + 4, 1); v.setUint32(p + 8, value); return; }
      const n = str ? value.length + 1 : value.length, size = str ? n : n * 8, to = size > 4 ? data : p + 8;
      v.setUint16(p + 2, str ? 2 : 5); v.setUint32(p + 4, n);
      if (size > 4) { v.setUint32(p + 8, data); data += size + size % 2; }
      if (str) [...value].forEach((c, k) => v.setUint8(to + k, c.charCodeAt(0)));
      else value.forEach(([a, b], k) => { v.setUint32(to + k * 8, a); v.setUint32(to + k * 8 + 4, b); });
    });
    return data;
  };
  const dms = d => { const s = Math.round(Math.abs(d) * 3600 * 1000); return [[Math.floor(s / 3600000), 1], [Math.floor(s / 60000) % 60, 1], [s % 60000, 1000]]; };
  v.setUint32(0, 0x4d4d002a); v.setUint32(4, 8);
  let end = 8 + 2 + 12 * (!!at + !!gps) + 4;
  const top = [];
  if (at) {
    top.push([0x8769, end]);
    end = put(end, [[0x9003, new Date(at + 9 * 3600e3).toISOString().slice(0, 19).replace(/-/g, ':').replace('T', ' ')], [0x9011, '+09:00']]);
  }
  if (gps) {
    top.push([0x8825, end]);
    end = put(end, [[1, gps[0] < 0 ? 'S' : 'N'], [2, dms(gps[0])], [3, gps[1] < 0 ? 'W' : 'E'], [4, dms(gps[1])]]);
  }
  put(8, top);
  const head = new DataView(new ArrayBuffer(12));
  head.setUint16(0, 0xffd8); head.setUint16(2, 0xffe1); head.setUint16(4, end + 8); head.setUint32(6, 0x45786966);
  return new Blob([head.buffer, v.buffer.slice(0, end), jpeg.slice(2)], { type: 'image/jpeg' });
}
