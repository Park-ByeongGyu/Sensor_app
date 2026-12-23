/* 센서 데이터 처리 핵심 (브라우저 전용, 외부로 아무것도 보내지 않음)
   scripts/*.py, faults.py, insight.py 와 같은 규칙을 자바스크립트로 옮긴 것 */
(function (G) {
'use strict';
const DAY = 864e5, HOUR = 36e5;
const META = new Set(['type', 'h/w product', 'f/w version', 'manufacture date', 'rot num', 'id', '번호', 'no', '순번']);
const MARKS = new Set(['DO_원본', 'DO_보정여부', '데이터구분', '센서고장']);
const KINDS = [['ph', /^p\.?h(?![a-z])/i], ['do', /^do(?![a-z])|용존산소/i], ['wt', /^wt(?![a-z])|^(water_?)?temp|수온/i],
  ['tds', /^(tds|ec|cond\w*)(?![a-z])|전기전도|용존고형/i], ['cl', /^(cl-|chloride)|염소이온/i]];
const kind = n => (KINDS.find(k => k[1].test(n)) || [null])[0];
const p2 = n => String(n).padStart(2, '0');

// ---------------------------------------------------------------- 시간
const TRE = /^\s*(\d{4})[-./](\d{1,2})[-./](\d{1,2})\.?(?:[T\s]+(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(AM|PM)?)?\s*$/i;
function parseTime(s) {
  const m = TRE.exec(s); if (!m) return NaN;
  let h = +(m[5] || 0); const ap = (m[4] || m[9] || '').toUpperCase();
  if ((ap === 'PM' || ap === '오후') && h < 12) h += 12; if ((ap === 'AM' || ap === '오전') && h === 12) h = 0;
  if (+m[2] > 12 || +m[3] > 31 || h > 24) return NaN;
  return Date.UTC(+m[1], m[2] - 1, +m[3], h, +(m[6] || 0), +(m[7] || 0)) + Math.round(+(m[8] || 0) * 1e3);
}
const D8 = t => new Date(t);
const ymd = t => { const d = D8(t); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`; };
const iso = t => { const d = D8(t); return `${ymd(t)}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`; };
const floorDay = t => Math.floor(t / DAY) * DAY;

// ---------------------------------------------------------------- 파일 읽기
async function inflate(buf) {
  return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
}
async function deflate(buf) {
  return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
}
function zipName(raw, utf) {
  if (!utf) { try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return new TextDecoder('euc-kr').decode(raw); } }
  return new TextDecoder().decode(raw);
}
/** zip 목록만 읽음 (내용은 필요할 때 조각으로 읽어 메모리를 아낌) */
async function zipList(blob) {
  const tail = new Uint8Array(await blob.slice(Math.max(0, blob.size - 66000)).arrayBuffer());
  let e = tail.length - 22; const v = new DataView(tail.buffer);
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw Error('zip 파일이 손상되어 열 수 없습니다.');
  const n = v.getUint16(e + 10, true), size = v.getUint32(e + 12, true), off = v.getUint32(e + 16, true);
  if (n === 65535 || off === 0xffffffff) throw Error('zip이 너무 큽니다. 폴더로 고르거나 나눠서 묶으세요.');
  const c = new Uint8Array(await blob.slice(off, off + size).arrayBuffer()), d = new DataView(c.buffer), out = [];
  for (let i = 0, p = 0; i < n && d.getUint32(p, true) === 0x02014b50; i++) {
    const f = d.getUint16(p + 8, true), nl = d.getUint16(p + 28, true), xl = d.getUint16(p + 30, true), cl = d.getUint16(p + 32, true);
    out.push({ name: zipName(c.subarray(p + 46, p + 46 + nl), f & 0x800), enc: !!(f & 1), method: d.getUint16(p + 10, true),
      csize: d.getUint32(p + 20, true), size: d.getUint32(p + 24, true), at: d.getUint32(p + 42, true) });
    p += 46 + nl + xl + cl;
  }
  return out;
}
async function zipRead(blob, e) {
  const h = new DataView(await blob.slice(e.at, e.at + 30).arrayBuffer()), s = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  const raw = await blob.slice(s, s + e.csize).arrayBuffer();
  if (e.method === 0) return new Uint8Array(raw);
  if (e.method !== 8) throw Error('지원하지 않는 압축 방식입니다.');
  return inflate(raw);
}
function decode(b) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('euc-kr').decode(b); }
}
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.includes('"')) return text.split(/\r\n|\n|\r/).filter(x => x !== '').map(x => x.split(','));
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unx = s => s.includes('&') ? s.replace(/&(#x?[\da-f]+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m) : s;
const texts = s => { let o = ''; for (const m of s.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)) o += unx(m[1]); return o; };
/** xlsx → [{name, rows}] */
async function parseXlsx(bytes) {
  const blob = new Blob([bytes]), list = await zipList(blob), by = new Map(list.map(e => [e.name.replace(/^\//, ''), e]));
  const get = async n => by.has(n) ? new TextDecoder().decode(await zipRead(blob, by.get(n))) : '';
  const wb = await get('xl/workbook.xml'), rel = await get('xl/_rels/workbook.xml.rels'), sst = await get('xl/sharedStrings.xml'), sty = await get('xl/styles.xml');
  if (!wb) throw Error('엑셀 파일을 읽지 못했습니다.');
  const at = (s, k) => { const m = new RegExp(`(?:^|\\s)${k}="([^"]*)"`).exec(s); return m ? unx(m[1]) : null; };
  const rels = {}; for (const m of rel.matchAll(/<(?:\w+:)?Relationship\s([^>]*)>/g)) rels[at(m[1], 'Id')] = at(m[1], 'Target');
  const strs = [...sst.matchAll(/<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(m => texts(m[1]));
  const fm = {}; for (const m of sty.matchAll(/<(?:\w+:)?numFmt\s([^>]*)>/g)) fm[at(m[1], 'numFmtId')] = at(m[1], 'formatCode');
  const xf = /<(?:\w+:)?cellXfs[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(sty), dates = xf ? [...xf[0].matchAll(/<(?:\w+:)?xf\s([^>]*)>/g)].map(m => {
    const id = +at(m[1], 'numFmtId'); return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (fm[id] ? /[ymdhs]/i.test(fm[id].replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) : false); }) : [];
  const base = /date1904="(1|true)"/.test(wb) ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30), out = [];
  for (const m of wb.matchAll(/<(?:\w+:)?sheet\s([^>]*)>/g)) {
    const t = rels[at(m[1], 'r:id') ?? at(m[1], '\\w+:id')]; if (!t || !/sheet/i.test(t) || /chartsheet/i.test(t)) continue;
    const x = await get(t[0] === '/' ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '')), rows = [];
    const rr = /<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g, cr = /<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g; let r, c;
    while ((r = rr.exec(x))) {
      const row = []; let col = -1; cr.lastIndex = 0;
      while ((c = cr.exec(r[1]))) {
        const a = c[1] || '', ref = /\sr="([A-Z]+)/.exec(a); col++;
        if (ref) { col = 0; for (let i = 0; i < ref[1].length; i++) col = col * 26 + ref[1].charCodeAt(i) - 64; col--; }
        if (c[2] === undefined) continue;
        const ty = /\st="(\w+)"/.exec(a), k = ty ? ty[1] : 'n', vm = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(c[2]); let v = vm ? unx(vm[1]) : '';
        if (k === 's') v = strs[+v] ?? ''; else if (k === 'inlineStr') v = texts(c[2]); else if (k === 'e') v = ''; else if (k === 'd') v = v.replace('T', ' ');
        else if (k === 'n' && v !== '') {
          const st = /\ss="(\d+)"/.exec(a);
          if (st && dates[+st[1]]) { const f = +v; if (f < 1) { const q = Math.round(f * 86400); v = `${p2(q / 3600 | 0)}:${p2(q / 60 % 60 | 0)}:${p2(q % 60)}`; } else { const z = base + Math.round(f * 86400e3 / 10) * 10; v = iso(z).replace('T', ' ') + (z % 1000 ? '.' + String(z % 1000).padStart(3, '0') : ''); } }
          else if (/e/i.test(v) || v.length > 14) v = String(+(+v).toPrecision(15));
        }
        row[col] = v;
      }
      for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
      if (row.some(z => z !== '')) rows.push(row);
    }
    out.push({ name: at(m[1], 'name') || 'Sheet', rows });
  }
  return out;
}
async function readSrc(src) {          // src: {file} 또는 {zip, entry}
  return src.file ? new Uint8Array(await src.file.arrayBuffer()) : zipRead(src.zip, src.entry);
}
/** → [{suffix, header, rows}] (엑셀은 시트마다 하나) */
async function readTables(src, name) {
  const b = await readSrc(src);
  if (/\.xls$/i.test(name) && b[0] === 0xd0) throw Error('옛 엑셀(.xls)은 읽지 못합니다. .xlsx로 저장하세요.');
  const sheets = /\.csv$/i.test(name) ? [{ rows: parseCsv(decode(b)) }] : await parseXlsx(b);
  return sheets.map(s => ({ suffix: sheets.length > 1 ? '_' + s.name.replace(/[\\/:*?"<>|]/g, '_').trim() : '',
    header: (s.rows[0] || []).map(x => String(x).trim()), rows: s.rows.slice(1) }));
}
const toNum = s => { if (s == null) return NaN; s = s.trim(); if (s === '') return NaN; const v = +s; return Number.isFinite(v) ? v : NaN; };
function column(t, i) { const o = new Float64Array(t.rows.length); for (let r = 0; r < o.length; r++) o[r] = toNum(t.rows[r][i]); return o; }
function findTime(t) {
  let i = t.header.findIndex(h => /time|일시|시간/i.test(h)); if (i >= 0) return i;
  for (i = 0; i < t.header.length; i++) { let ok = 0; for (const r of t.rows) if (!Number.isNaN(parseTime(r[i] ?? ''))) ok++; if (t.rows.length && ok / t.rows.length > .9) return i; }
  return -1;
}
function findDo(header, want) {
  if (want) return header.indexOf(want);
  const n = header.map((h, i) => [h, i]).filter(x => x[0] !== 'DO_원본' && x[0] !== 'DO_보정여부');
  const ex = n.filter(x => x[0].toUpperCase() === 'DO' || x[0] === '용존산소'); if (ex.length === 1) return ex[0][1];
  const c = n.filter(x => x[0].toUpperCase().startsWith('DO') || x[0].includes('용존산소')); return c.length === 1 ? c[0][1] : -1;
}

// ---------------------------------------------------------------- 고장값
const isCode = v => (v >= 65500 && v <= 65535) || v === 32767 || v === -32768;
function oddScale(name, m) { const k = kind(name); return (k === 'ph' && m > 14) || (k === 'wt' && m > 100) || (k === 'do' && m > 200); }
/** 고장 행 표시 (없으면 null). doMin을 주면 그 값 이하인 DO도 고장 */
function faultMask(name, v, med, extra, doMin) {
  const k = kind(name), m = med[name] ?? NaN, odd = oddScale(name, m), code = !(m >= 30000); let b = null;
  for (let i = 0; i < v.length; i++) {
    const x = v[i]; if (x !== x) continue;
    if ((code && isCode(x)) || extra.includes(x) || (!odd && ((k === 'ph' && (x <= 0 || x > 14)) || (k === 'wt' && (x < -5 || x > 100 || (x === 0 && m > 5))) || (k === 'do' && (x < 0 || x > 200))))
      || (k === 'tds' && x <= 0) || (k === 'do' && doMin != null && x <= doMin)) (b ||= new Uint8Array(v.length))[i] = 1;
  }
  return b;
}
function median(a) { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; }

// ---------------------------------------------------------------- 학습 (히스토그램 그래디언트 부스팅)
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
/** scikit-learn HistGradientBoostingRegressor 와 같은 방식·설정 (잎 31, 최소 20행, 1만 행 초과 시 조기 종료) */
function train(X, y, { iters, lr = .05, leaves = 31, minLeaf = 20, tick } = {}) {
  const N = y.length, F = X.length, rand = rng(1), cuts = [], B = [];
  for (const x of X) {
    const s = x.filter(v => v === v).sort(); let u = [];
    for (let i = 0; i < s.length && u.length <= 255; i++) if (!i || s[i] !== s[i - 1]) u.push(s[i]);
    let c = [];
    if (u.length <= 255) for (let i = 1; i < u.length; i++) c.push((u[i] + u[i - 1]) / 2);
    else { for (let q = 1; q < 255; q++) c.push(s[Math.floor(q / 255 * s.length)]); c = [...new Set(c)]; }
    const cut = Float64Array.from(c), b = new Uint8Array(N);
    for (let i = 0; i < N; i++) { const v = x[i]; if (v !== v) { b[i] = 255; continue; } let lo = 0, hi = cut.length; while (lo < hi) { const m = lo + hi >> 1; if (v <= cut[m]) hi = m; else lo = m + 1; } b[i] = lo; }
    cuts.push(cut); B.push(b);
  }
  const stop = N > 10000, order = new Int32Array(N); for (let i = 0; i < N; i++) order[i] = i;
  for (let i = N - 1; i > 0; i--) { const j = rand() * (i + 1) | 0, t = order[i]; order[i] = order[j]; order[j] = t; }
  const nv = stop ? Math.round(N * .1) : 0, val = order.slice(0, nv), rows = order.slice(nv).sort(), n = rows.length;
  let base = 0; for (const r of rows) base += y[r]; base /= n || 1;
  const pred = new Float64Array(N).fill(base), grad = new Float64Array(N), g = new Float64Array(n), tmp = new Int32Array(n), W = 512, trees = [], hist = [];
  const loss = () => { let s = 0; for (const r of val) s += (pred[r] - y[r]) ** 2; return s / nv / 2; };
  const score = stop ? [loss()] : null;
  const build = (a, z) => {
    const h = hist.pop() || new Float64Array(W * F); h.fill(0);
    for (let i = a; i < z; i++) g[i] = grad[rows[i]];
    for (let f = 0; f < F; f++) { const b = B[f], o = f * W; for (let i = a; i < z; i++) { const k = o + (b[rows[i]] << 1); h[k] += g[i]; h[k + 1]++; } }
    return h;
  };
  const best = nd => {
    nd.gain = 0; const { h, G, C } = nd, par = G * G / C; if (C < 2 * minLeaf) return;
    for (let f = 0; f < F; f++) {
      const o = f * W, K = cuts[f].length, mg = h[o + 510], mc = h[o + 511];
      for (let side = 0; side < (mc ? 2 : 1); side++) {      // side 1: 빈칸을 왼쪽으로
        let gl = side ? mg : 0, cl = side ? mc : 0;
        for (let k = 0; k < K; k++) {
          gl += h[o + 2 * k]; cl += h[o + 2 * k + 1]; const cr = C - cl; if (cl < minLeaf) continue; if (cr < minLeaf) break;
          const gr = G - gl, q = gl * gl / cl + gr * gr / cr - par;
          if (q > nd.gain + 1e-12) { nd.gain = q; nd.f = f; nd.k = k; nd.ml = mc ? side : (cl > cr ? 1 : 0); }
        }
      }
    }
  };
  for (let it = 0; it < iters; it++) {
    for (const r of rows) grad[r] = pred[r] - y[r];
    const t = { f: [], c: [], l: [], r: [], m: [], v: [] }, add = () => { t.f.push(-1); t.c.push(0); t.l.push(0); t.r.push(0); t.m.push(0); t.v.push(0); return t.f.length - 1; };
    let G0 = 0; for (const r of rows) G0 += grad[r];
    const root = { a: 0, z: n, G: G0, C: n, id: add(), h: null }; root.h = build(0, n); best(root); const open = [root];
    while (open.length < leaves) {
      let bi = -1; for (let i = 0; i < open.length; i++) if (open[i].gain > 0 && (bi < 0 || open[i].gain > open[bi].gain)) bi = i;
      if (bi < 0) break;
      const nd = open.splice(bi, 1)[0], b = B[nd.f]; let w = nd.a, q = 0;
      for (let i = nd.a; i < nd.z; i++) { const r = rows[i], x = b[r]; if (x === 255 ? nd.ml : x <= nd.k) rows[w++] = r; else tmp[q++] = r; }
      rows.set(tmp.subarray(0, q), w);
      const L = { a: nd.a, z: w }, R = { a: w, z: nd.z }, sm = w - nd.a <= nd.z - w ? L : R, bg = sm === L ? R : L;
      sm.h = build(sm.a, sm.z); bg.h = nd.h; for (let i = 0; i < bg.h.length; i++) bg.h[i] -= sm.h[i];
      sm.G = 0; for (let i = sm.a; i < sm.z; i++) sm.G += g[i]; bg.G = nd.G - sm.G; L.C = L.z - L.a; R.C = R.z - R.a;
      t.f[nd.id] = nd.f; t.c[nd.id] = cuts[nd.f][nd.k]; t.m[nd.id] = nd.ml; L.id = t.l[nd.id] = add(); R.id = t.r[nd.id] = add();
      t.k ||= []; t.k[nd.id] = nd.k; best(L); best(R); open.push(L, R);
    }
    for (const l of open) { const v = -lr * l.G / l.C; t.v[l.id] = v; for (let i = l.a; i < l.z; i++) pred[rows[i]] += v; hist.push(l.h); }
    for (const r of val) { let i = 0; while (t.f[i] >= 0) { const x = B[t.f[i]][r]; i = (x === 255 ? t.m[i] : x <= t.k[i]) ? t.l[i] : t.r[i]; } pred[r] += t.v[i]; }
    trees.push(t); if (tick && it % 10 === 0) tick(it, iters);
    if (stop) { score.push(loss()); if (score.length > 11) { const ref = score[score.length - 11] - 1e-7; let ok = false; for (let i = score.length - 10; i < score.length; i++) if (score[i] < ref) ok = true; if (!ok) break; } }
  }
  const T = trees.reduce((a, t) => a + t.f.length, 0), m = { base, start: new Int32Array(trees.length), f: new Int16Array(T), c: new Float64Array(T), l: new Int32Array(T), r: new Int32Array(T), m: new Uint8Array(T), v: new Float64Array(T) }; let o = 0;
  trees.forEach((t, j) => { m.start[j] = o; for (let i = 0; i < t.f.length; i++) { m.f[o + i] = t.f[i]; m.c[o + i] = t.c[i]; m.l[o + i] = o + t.l[i]; m.r[o + i] = o + t.r[i]; m.m[o + i] = t.m[i]; m.v[o + i] = t.v[i]; } o += t.f.length; });
  return m;
}
function predict(m, x) { let s = m.base; for (const st of m.start) { let i = st; while (m.f[i] >= 0) { const v = x[m.f[i]]; i = (v !== v ? m.m[i] : v <= m.c[i]) ? m.l[i] : m.r[i]; } s += m.v[i]; } return s; }
const angle = t => 2 * Math.PI * (Math.floor((t - floorDay(t)) / 6e4)) / 1440;

// ---------------------------------------------------------------- 경로에서 날짜 찾기
function parseDate(s) {
  let m = /(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})/.exec(s); if (m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) return [+m[1], +m[2], +m[3]];
  m = /(?<!\d)(\d{1,2})[.\-_](\d{1,2})(?!\d)/.exec(s); if (m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) return [null, +m[1], +m[2]];
  return null;
}
function timeFromName(stem) { const m = /(20\d{2})[-_. ]?(\d{2})[-_. ]?(\d{2})[-_. ](\d{2})[-_.:]?(\d{2})(?!\d)/.exec(stem); if (!m || +m[2] > 12 || +m[3] > 31 || +m[4] > 23 || +m[5] > 59) return null; return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]); }
function pathInfo(rel) {               // rel: 'A지점/11.05/2026.11.05.16.27.csv'
  const p = rel.split('/'), stem = p.pop().replace(/\.[^.]+$/, ''), dirs = p; let d = parseDate(stem); const inName = !!d;
  if (!d) for (let i = dirs.length - 1; i >= 0 && !d; i--) d = parseDate(dirs[i]);
  const dated = dirs.length && parseDate(dirs[dirs.length - 1]);
  return { stem, date: d, inName, site: (dated || !inName ? dirs.slice(0, -1) : dirs).join('/'), named: timeFromName(stem) };
}
const GD = /(20\d{2}[-_.]?\d{2}[-_.]?\d{2})|((?<!\d)\d{1,2}[.\-_]\d{1,2}(?!\d))/g;
function groupName(rel) { const p = rel.replace(/\.[^./]+$/, '').split('/').map(x => x.replace(GD, '').replace(/^[ _\-.]+|[ _\-.]+$/g, '')); return p.filter(Boolean).join(' / ') || '전체'; }

// ---------------------------------------------------------------- 출력
const cell = s => /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
function toCsv(header, rows) { const o = [header.map(cell).join(',')]; for (const r of rows) { let l = cell(r[0] ?? ''); for (let i = 1; i < header.length; i++) l += ',' + cell(r[i] ?? ''); o.push(l); } return new TextEncoder().encode('\ufeff' + o.join('\r\n') + '\r\n'); }
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ c >>> 1 : c >>> 1; t[i] = c; } return t; })();
function crc32(b) { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ c >>> 8; return (c ^ -1) >>> 0; }
async function pack(bytes) { const z = await deflate(bytes); return { crc: crc32(bytes), size: bytes.length, csize: z.length, blob: new Blob([z]) }; }
function makeZip(files) {              // files: [{name, crc, size, csize, blob}]
  if (files.length > 65000) throw Error('결과 파일이 6만 5천 개를 넘습니다. 데이터를 나눠서 처리하세요.');
  const parts = [], cen = [], te = new TextEncoder(), d = new Date(); let off = 0;
  const dt = (d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1), dd = (d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate());
  for (const f of files) {
    const n = te.encode(f.name), h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
    for (const [v, o] of [[h, 6], [c, 8]]) { v.setUint16(o, 0x800, true); v.setUint16(o + 2, 8, true); v.setUint16(o + 4, dt, true); v.setUint16(o + 6, dd, true); v.setUint32(o + 8, f.crc, true); v.setUint32(o + 12, f.csize, true); v.setUint32(o + 16, f.size, true); v.setUint16(o + 20, n.length, true); }
    c.setUint32(42, off, true); parts.push(h.buffer, n, f.blob); cen.push(c.buffer, n); off += 30 + n.length + f.csize;
  }
  if (off > 0xfffffff0) throw Error('결과가 4GB를 넘습니다. 데이터를 나눠서 처리하세요.');
  const cs = cen.reduce((a, x) => a + x.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cs, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...cen, e.buffer], { type: 'application/zip' });
}

// ---------------------------------------------------------------- 그래프 분석 (insight.py)
/** tables: [{rel, time, cols:{이름:Float32Array}, gen, doEst, bad:{이름:Uint8Array}}] → Map(묶음 → 정렬된 데이터) */
function groups(tables) {
  const by = new Map(); for (const t of tables) { if (!t.time || !t.time.length || !Object.keys(t.cols).length) continue; const g = groupName(t.rel); (by.get(g) || by.set(g, []).get(g)).push(t); }
  const out = new Map();
  for (const [g, L] of by) {
    const first = new Map(L.map(t => [t, t.time.find(v => v === v) ?? Infinity])); L.sort((a, b) => first.get(a) - first.get(b));
    let n = 0; for (const t of L) for (const v of t.time) if (v === v) n++; if (!n) continue;
    const names = []; for (const t of L) for (const c in t.cols) if (!names.includes(c)) names.push(c);
    let time = new Float64Array(n), sorted = true; const cols = {}; for (const c of names) cols[c] = { v: new Float32Array(n).fill(NaN), est: new Uint8Array(n), bad: new Uint8Array(n) };
    let o = 0; for (const t of L) { const idx = []; for (let i = 0; i < t.time.length; i++) if (t.time[i] === t.time[i]) idx.push(i);
      idx.forEach((i, k) => { time[o + k] = t.time[i]; if (o + k && time[o + k] < time[o + k - 1]) sorted = false; });
      for (const c in t.cols) { const s = t.cols[c], d = cols[c], b = t.bad?.[c], de = kind(c) === 'do' ? t.doEst : null; idx.forEach((i, k) => { d.v[o + k] = s[i]; if (t.gen || (de && de[i])) d.est[o + k] = 1; if (b && b[i]) { d.bad[o + k] = 1; d.v[o + k] = NaN; } }); }
      if (t.gen) for (const c of names) cols[c].est.fill(1, o, o + idx.length); o += idx.length; }
    if (!sorted) { const ix = Uint32Array.from(time.keys()).sort((a, b) => time[a] - time[b] || a - b), re = (a, C) => { const r = new C(n); for (let i = 0; i < n; i++) r[i] = a[ix[i]]; return r; }; time = re(time, Float64Array); for (const c of names) { const d = cols[c]; d.v = re(d.v, Float32Array); d.est = re(d.est, Uint8Array); d.bad = re(d.bad, Uint8Array); } }
    for (const c of names) { let a = NaN, vary = false; for (const v of cols[c].v) if (v === v) { if (a !== a) a = v; else if (v !== a) { vary = true; break; } } if (!vary) delete cols[c]; }
    if (Object.keys(cols).length) out.set(g, { time, cols });
  }
  return out;
}
const num = (x, d = 3) => x == null || x !== x ? null : +x.toFixed(d);
function quant(a, q) { const s = Float64Array.from(a).sort(), p = (s.length - 1) * q, i = Math.floor(p); return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (p - i); }
function binMean(time, v, est, useEst, a, z, t0, w, n) { const s = new Float64Array(n), c = new Int32Array(n); for (let i = a; i < z; i++) if (v[i] === v[i] && (useEst || !est[i])) { const k = Math.floor((time[i] - t0) / w); s[k] += v[i]; c[k]++; } for (let i = 0; i < n; i++) s[i] = c[i] ? s[i] / c[i] : NaN; return s; }
const avg = a => { let s = 0, n = 0; for (const v of a) if (v === v) { s += v; n++; } return n ? s / n : NaN; };
const pct = x => Math.round(x * 100) + '%';
function analyze(g, o) {
  const { time, cols } = g, names = Object.keys(cols), N = time.length, use = !!o.use_est, h0 = Math.floor(time[0] / HOUR) * HOUR, hn = Math.floor((time[N - 1] - h0) / HOUR) + 1, base = {}, conds = [];
  for (const c of names) {
    base[c] = binMean(time, cols[c].v, cols[c].est, false, 0, N, h0, HOUR, hn); const k = kind(c), d = k === 'ph' ? 'low' : k ? 'high' : null, q = o.conds?.[c], side = q && (q.dir === 'low' || q.dir === 'high') ? q.dir : d || 'high';
    const s = base[c].filter(v => v === v), auto = s.length ? num(quant(s, side === 'low' ? .25 : .75), 2) : null; let limit = auto, own = false;
    if (q && String(q.limit ?? '').trim()) { limit = +q.limit; own = true; if (!Number.isFinite(limit)) throw Error(`'${c}' 기준값에 숫자를 넣으세요: ${q.limit}`); }
    conds.push({ name: c, on: (q ? !!q.on : d != null) && limit != null, dir: side, limit, own, known: d != null });
  }
  const act = conds.filter(c => c.on), need = Math.min(Math.max(1, parseInt(o.need) || 2), Math.max(1, act.length)), hold = Math.max(1, parseInt(o.hold) || 3);
  const lo = o.from ? Date.parse(o.from + 'T00:00Z') : -Infinity, hi = o.to ? Date.parse(o.to + 'T00:00Z') + DAY : Infinity; let a = 0, z = N; while (a < N && time[a] < lo) a++; while (z > a && time[z - 1] >= hi) z--;
  if (a >= z) throw Error('고른 기간에 데이터가 없습니다.');
  const diff = []; const sk = Math.max(1, Math.floor((z - a) / 200000)); for (let i = a + 1; i < z; i += sk) if (time[i] > time[i - 1]) diff.push(time[i] - time[i - 1]);
  const dt = diff.length ? median(diff) : 6e5; let w = Math.ceil(Math.max(dt, (time[z - 1] - time[a]) / 900, 1000) / 1000) * 1000; if (w > 6e4) w = Math.ceil(w / 6e4) * 6e4;
  const d0 = floorDay(time[a]), t0 = d0 + Math.floor((time[a] - d0) / w) * w, n = Math.floor((time[z - 1] - t0) / w) + 1, series = {}, fault = {}; let estN = 0;
  for (const c of names) {
    const { v, est, bad } = cols[c], m = binMean(time, v, est, true, a, z, t0, w, n), es = new Float64Array(n), ct = new Int32Array(n), bd = new Uint8Array(n); let bn = 0;
    for (let i = a; i < z; i++) { const k = Math.floor((time[i] - t0) / w); ct[k]++; es[k] += est[i]; estN += est[i]; if (bad[i]) { bd[k] = 1; bn++; } }
    const V = new Array(n), E = new Array(n); let pv = -1; for (let i = 0; i < n; i++) { V[i] = num(m[i]); E[i] = ct[i] ? +(es[i] / ct[i] >= .5) : i && ct[i - 1] ? +(es[i - 1] / ct[i - 1] >= .5) : 0; if (m[i] === m[i]) { if (pv >= 0 && i - pv > 1) V[pv + 1] = num(m[pv] + (m[i] - m[pv]) / (i - pv)); pv = i; } }
    series[c] = { v: V, e: E }; if (bn) { const r = []; for (let i = 0; i < n; i++) if (bd[i]) { if (r.length && r[r.length - 1][1] === i) r[r.length - 1][1]++; else r.push([i, i + 1]); } fault[c] = { n: bn, r }; }
  }
  const H0 = Math.floor(time[a] / HOUR) * HOUR, HN = Math.floor((time[z - 1] - H0) / HOUR) + 1, mh = {}, hr = {}; for (const c of names) { mh[c] = binMean(time, cols[c].v, cols[c].est, false, a, z, H0, HOUR, HN); hr[c] = use ? binMean(time, cols[c].v, cols[c].est, true, a, z, H0, HOUR, HN) : mh[c]; }
  const tol = c => 1e-6 * Math.max(1, Math.abs(c.limit)), hit = (c, i) => c.dir === 'low' ? hr[c.name][i] <= c.limit + tol(c) : hr[c.name][i] >= c.limit - tol(c), judged = new Uint8Array(HN), flag = new Uint8Array(HN), risk = new Uint8Array(HN), periods = [];
  for (let i = 0; i < HN; i++) { let ok = 0, h = 0; for (const c of act) { if (hr[c.name][i] === hr[c.name][i]) ok++; if (hit(c, i)) h++; } if (ok && (h >= need || h + act.length - ok < need)) judged[i] = 1; if (judged[i] && h >= need) risk[i] = 1; }
  const eh = {}; if (use) for (const c of act) { const s = new Float64Array(HN), k = new Int32Array(HN); for (let i = a; i < z; i++) { const q = Math.floor((time[i] - H0) / HOUR); s[q] += cols[c.name].est[i]; k[q]++; } eh[c.name] = s.map((x, i) => k[i] ? x / k[i] : NaN); }
  for (let i = 0; i < HN;) { if (!risk[i]) { i++; continue; } let j = i; while (j < HN && risk[j]) j++; if (j - i >= hold) { flag.fill(1, i, j); const mean = {}, hs = []; let e = 0; for (const c of act) { mean[c.name] = num(avg(hr[c.name].subarray(i, j)), 2); let q = 0; for (let k = i; k < j; k++) q += hit(c, k); if (q / (j - i) >= .5) hs.push(c.name); } if (use) for (let k = i; k < j; k++) e += Math.max(...act.map(c => eh[c.name][k] || 0)); periods.push({ s: iso(H0 + i * HOUR), e: iso(H0 + j * HOUR), h: j - i, mean, hit: hs, est: use && e / (j - i) >= .5 }); } i = j; }
  const daily = []; for (let i = 0; i < HN; i++) { const d = ymd(H0 + i * HOUR), l = daily[daily.length - 1], x = l && l.d === d ? l : (daily.push({ d, h: 0, n: 0 }), daily[daily.length - 1]); x.h += flag[i]; x.n += judged[i]; }
  let jn = 0, rn = 0; for (let i = 0; i < HN; i++) { jn += judged[i]; rn += flag[i]; }
  const notes = [], when = t => { const d = D8(t); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; };
  if (rn && jn) {
    const s = new Float64Array(24), k = new Int32Array(24); for (let i = 0; i < HN; i++) if (judged[i]) { const h = D8(H0 + i * HOUR).getUTCHours(); k[h]++; s[h] += flag[i]; } let b = -1, m = 0; for (let h = 0; h < 24; h++) if (k[h] >= 3) { m++; if (b < 0 || s[h] / k[h] > s[b] / k[b]) b = h; }
    if (m >= 12 && s[b] / k[b] >= 1.5 * rn / jn) notes.push(['몰리는 시간대', `${b}시~${b + 1}시에 가장 잦습니다. 이 시간대의 ${pct(s[b] / k[b])}가 위험 구간이고, 전체 평균은 ${pct(rn / jn)}입니다.`]);
    const top = act.map(c => { let q = 0; for (let i = 0; i < HN; i++) if (flag[i]) q += hit(c, i); return [c, q / rn]; }).sort((x, y) => y[1] - x[1]).filter(x => x[1] > 0); notes.push(['위험 구간의 주된 조건', top.map(([c, v]) => `${c.name} ${c.dir === 'low' ? '낮음' : '높음'} ${pct(v)}`).join(', ') + '. 위험 구간 중 해당 조건에 걸린 시간의 비율입니다.']);
  }
  const mv = []; for (const c of names) { const ds = new Map(); mh[c].forEach((v, i) => { if (v === v) { const d = floorDay(H0 + i * HOUR), q = ds.get(d) || [0, 0]; q[0] += v; q[1]++; ds.set(d, q); } }); const s = [...ds.values()].map(q => q[0] / q[1]); if (s.length < 6) continue; const k = Math.floor(s.length / 3), x = avg(s.slice(0, k)), y = avg(s.slice(-k)), f = mh[c].filter(v => v === v), m = avg(f), sd = Math.sqrt(f.reduce((p, v) => p + (v - m) ** 2, 0) / (f.length - 1)); if (sd && Math.abs(y - x) >= .5 * sd) mv.push([Math.abs(y - x) / sd, `${c} ${x.toFixed(2)} → ${y.toFixed(2)}`]); }
  if (mv.length) notes.push(['기간 앞뒤 변화', mv.sort((x, y) => y[0] - x[0]).slice(0, 4).map(x => x[1]).join(', ') + '. 기간 앞 1/3과 뒤 1/3의 측정값 평균입니다.']);
  const pr = []; for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) { let k = 0, sx = 0, sy = 0; const x = mh[names[i]], y = mh[names[j]]; for (let q = 0; q < HN; q++) if (x[q] === x[q] && y[q] === y[q]) { k++; sx += x[q]; sy += y[q]; } if (k < 24) continue; sx /= k; sy /= k; let xy = 0, xx = 0, yy = 0; for (let q = 0; q < HN; q++) if (x[q] === x[q] && y[q] === y[q]) { xy += (x[q] - sx) * (y[q] - sy); xx += (x[q] - sx) ** 2; yy += (y[q] - sy) ** 2; } const r = xy / Math.sqrt(xx * yy); if (Math.abs(r) >= .5) pr.push([r, names[i], names[j]]); }
  if (pr.length) notes.push(['함께 움직이는 센서', pr.sort((x, y) => Math.abs(y[0]) - Math.abs(x[0])).slice(0, 3).map(([r, x, y]) => `${x}와 ${y} ${r > 0 ? '같은' : '반대'} 방향(r=${r.toFixed(2)})`).join(', ') + '. 함께 움직인다는 뜻이며 원인을 말해 주지는 않습니다.']);
  const span = (arr) => { let f = -1, l = -1; for (let i = a; i < z; i++) if (arr[i]) { if (f < 0) f = i; l = i; } return [f, l]; };
  for (const c in fault) { const [f, l] = span(cols[c].bad); notes.push(['센서 고장', `${c} ${fault[c].n.toLocaleString()}행이 고장값이라 그래프와 판정에서 뺐습니다. 처음은 ${when(time[f])}, 마지막은 ${when(time[l])}입니다.`]); }
  for (const c of names) if (kind(c) === 'do') { let k = 0; for (let i = a; i < z; i++) k += cols[c].est[i]; if (k) { const [f, l] = span(cols[c].est); notes.push(['DO 추정 구간', `${c} ${k.toLocaleString()}행이 추정값입니다. ${when(time[f])}부터 ${when(time[l])} 사이에 있습니다.`]); break; } }
  return { t0: iso(t0), step: w / 1000, n, series, fault, conds, need, hold, active: act.length, periods, daily, judged: jn, risk: rn, hours: HN, est_share: num(estN / ((z - a) * names.length), 4), notes, first: ymd(time[0]), last: ymd(time[N - 1]) };
}
G.Core = { DAY, META, MARKS, kind, parseTime, iso, ymd, floorDay, zipList, zipRead, readTables, toNum, column, findTime, findDo, isCode, oddScale, faultMask, median, rng, train, predict, angle, parseDate, pathInfo, groupName, toCsv, pack, makeZip, groups, analyze };
})(typeof self !== 'undefined' ? self : globalThis);
