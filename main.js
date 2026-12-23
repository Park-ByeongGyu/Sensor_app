/* 전체 순서 관리: 읽기 → 고장값 → DO 학습·채우기 → 빈 파일 → zip */
const C = Core;
const span = s => { s = Math.round(s); return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${Math.floor(s / 3600)}시간 ${Math.floor(s % 3600 / 60)}분`; };
class Pool {
  constructor(n) { this.q = []; this.dead = null; this.all = Array.from({ length: n }, () => this.make()); }
  make() {
    const w = new Worker('worker.js'), o = { w, job: null };
    w.onmessage = e => { if (e.data.tick !== undefined) return o.job?.tick?.(e.data.tick, e.data.of); const j = o.job; o.job = null; e.data.err ? j.no(Error(e.data.err)) : j.ok(e.data.ok); this.next(o); };
    w.onerror = e => { const j = o.job; o.job = null; j?.no(Error('처리 중 오류가 났습니다. 메모리가 모자랄 수 있습니다.')); this.next(o); }; return o;
  }
  next(o) { if (!o.job && this.q.length) { o.job = this.q.shift(); o.w.postMessage(o.job.m); } }
  run(m, tick) { if (this.dead) return Promise.reject(this.dead); return new Promise((ok, no) => { this.q.push({ m, ok, no, tick }); for (const o of this.all) this.next(o); }); }
  broadcast(m) { return Promise.all(this.all.map(o => new Promise((ok, no) => { o.job = { ok, no }; o.w.postMessage(m); }))); }
  kill(msg) { this.dead = Error(msg); for (const o of this.all) { o.w.terminate(); o.job?.no(this.dead); } for (const j of this.q) j.no(this.dead); this.q = []; }
}
const EXT = /\.(csv|xlsx|xlsm)$/i, OLD = /(_DO보정|_생성보완)$|_처리결과_\d{8}_\d{6}$/, STEPS = ['3_빈파일채움', '2_DO채움', '1_CSV변환'];
/** 고른 파일·zip → {root, items:[{rel, src}], xls:개수} */
async function collect(files) {
  let L = [], root = '';
  for (const f of files) {
    const rel = f.webkitRelativePath || f.name;
    if (/\.zip$/i.test(rel) && !f.webkitRelativePath) { root ||= f.name.replace(/\.zip$/i, ''); for (const e of await C.zipList(f)) { const n = e.name.replace(/\\/g, '/'); if (/\/$/.test(n) || n.startsWith('__MACOSX')) continue; if (e.enc && EXT.test(n)) throw Error('암호가 걸린 zip은 열 수 없습니다.'); L.push({ rel: n, src: { zip: f, entry: e } }); } }
    else L.push({ rel, src: { file: f } });
  }
  const xls = L.filter(x => /\.xls$/i.test(x.rel)).length;
  L = L.filter(x => EXT.test(x.rel) && !/(^|\/)(~\$|\._)[^/]*$/.test(x.rel));
  for (;;) { const a = L[0]?.rel.split('/'); if (!a || a.length < 2 || !L.every(x => x.rel.startsWith(a[0] + '/'))) break; if (STEPS.includes(a[0]) || (!OLD.test(a[0]) && C.parseDate(a[0]))) break; root = a[0]; L.forEach(x => { x.rel = x.rel.slice(a[0].length + 1); }); }
  const st = STEPS.find(s => L.some(x => x.rel.startsWith(s + '/'))); if (st) { L = L.filter(x => x.rel.startsWith(st + '/')); L.forEach(x => { x.rel = x.rel.slice(st.length + 1); }); }
  L = L.filter(x => !x.rel.split('/').slice(0, -1).some(d => OLD.test(d)));
  const seen = new Set(L.filter(x => !/\.csv$/i.test(x.rel)).map(x => x.rel.replace(/\.[^.]+$/, ''))); L = L.filter(x => !/\.csv$/i.test(x.rel) || !seen.has(x.rel.replace(/\.csv$/i, '')));
  L.sort((a, b) => a.rel < b.rel ? -1 : 1); return { root: root || '센서데이터', items: L, xls };
}
/** opt: {doFill, gap, zip, decimals, doMin, doMax, extra, doCol, cap}; ui: {phase(name,all), tick(now), say(text,kind)} */
async function process(data, opt, ui, pool) {
  const say = ui.say, tables = [], failed = [], rnd = C.rng(7); let done = 0;
  const each = async (list, name, fn) => { ui.phase(name, list.length); let d = 0; await Promise.all(list.map(async x => { await fn(x); ui.tick(++d); })); };
  // 1) 읽기
  await each(data.items, '파일 읽기', async it => {
    try { for (const r of await pool.run({ type: 'read', src: it.src, name: it.rel })) tables.push({ ...r, src: it.src, name: it.rel, rel: it.rel.replace(/\.[^.]+$/, '') + r.suffix + '.csv' }); }
    catch (e) { if (pool.dead) throw e; failed.push([it.rel, e.message]); }
  });
  tables.sort((a, b) => a.rel < b.rel ? -1 : 1); if (!tables.length) throw Error('읽을 수 있는 파일이 없습니다. ' + (failed[0]?.[1] || ''));
  const total = tables.reduce((a, t) => a + t.n, 0); say(`파일 ${tables.length.toLocaleString()}개, ${total.toLocaleString()}행을 읽음`);
  if (opt.zip && tables.some(t => t.done)) throw Error('이미 처리한 결과입니다. 처리 없이 그래프만 보기를 누르세요. 다시 처리하려면 원본 데이터를 고르세요.');
  // 2) 평소 값과 고장값
  ui.phase('고장값 확인', tables.length);
  const names = [...new Set(tables.flatMap(t => Object.keys(t.cols)))], med = {}, step = Math.max(1, Math.floor(total / 1e6)), extraF = opt.extra.map(Math.fround), faults = {};
  for (const c of names) { const s = []; let q = 0; for (const t of tables) { const v = t.cols[c]; if (v) for (; q < v.length; q += step) if (v[q] === v[q] && !C.isCode(v[q])) s.push(v[q]); q -= t.n; if (q < 0) q = 0; } med[c] = C.median(s); if (C.oddScale(c, med[c])) say(`${c}의 평소 값이 ${med[c].toFixed(2)}라서 단위가 다른 것으로 보고, 오류 숫자만 고장으로 처리함`, 'warn'); }
  const doMin0 = opt.doFill ? null : opt.doMin;
  for (const t of tables) { t.bad = t.rec || {}; for (const c in t.cols) { const b = C.faultMask(c, t.cols[c], med, extraF, doMin0); if (b) { let k = 0; const v = t.cols[c], o = t.bad[c] ||= b; for (let i = 0; i < b.length; i++) if (b[i]) { o[i] = 1; v[i] = NaN; k++; } faults[c] = (faults[c] || 0) + k; } } if (++done % 500 === 0) { ui.tick(done); await new Promise(r => setTimeout(r)); } }
  for (const c in faults) say(`고장값으로 뺀 ${c}: ${faults[c].toLocaleString()}행`);
  const S = { med, extra: opt.extra, doMin: opt.doMin, doMax: opt.doMax, doCol: opt.doCol, decimals: opt.decimals, doFill: opt.doFill, gap: opt.gap, model: null, feats: [] }, res = { faults, failed, tables, root: data.root, rows: [], metrics: null, files: [] };
  // 3) DO 학습
  const full = tables.filter(t => t.n), empty = tables.filter(t => !t.n);
  if (opt.doFill) {
    ui.phase('DO 학습', 0); await new Promise(r => setTimeout(r));
    const use = full.map(t => { const i = C.findDo(t.header, opt.doCol); return i >= 0 && t.cols[t.header[i]] ? [t, t.header[i]] : null; }).filter(Boolean);
    if (!use.length) throw Error('DO 컬럼이 있는 파일을 찾지 못했습니다. 세부 설정에서 DO 컬럼 이름을 넣거나, DO 채우기를 끄세요.');
    const good = (v, i) => v[i] > opt.doMin && !(opt.doMax != null && v[i] > opt.doMax), feats = [...new Set(use.flatMap(([t, d]) => Object.keys(t.cols).filter(c => c !== d)))]; let n = 0; for (const [t, d] of use) for (let i = 0; i < t.n; i++) if (good(t.cols[d], i)) n++;
    if (n < 50) throw Error('학습에 쓸 정상 DO값이 50행보다 적습니다. DO가 정상인 날짜를 더 넣거나, DO 채우기를 끄세요.');
    const p = Math.min(1, opt.cap / n), X = Array.from({ length: feats.length + 2 }, () => []), y = [], va = [];
    for (const [t, d] of use) { const v = t.cols[d]; let g = 0; for (let i = 0; i < t.n; i++) if (good(v, i)) g++; const cut = Math.floor(g * .8); let k = 0; const fc = feats.map(f => t.cols[f]);
      for (let i = 0; i < t.n; i++) if (good(v, i)) { const isV = k++ >= cut; if (p < 1 && rnd() >= p) continue; fc.forEach((c, f) => X[f].push(c ? c[i] : NaN)); const a = t.time ? C.angle(t.time[i]) : NaN; X[feats.length].push(Math.sin(a)); X[feats.length + 1].push(Math.cos(a)); y.push(v[i]); va.push(isV); } }
    const pick = (a, w) => { const o = []; for (let i = 0; i < a.length; i++) if (va[i] === w) o.push(a[i]); return Float32Array.from(o); }, F = a => Float32Array.from(a), prog = [0, 0], tk = j => (i, of) => { prog[j] = i / of; ui.tick(Math.round((prog[0] + prog[1]) * 50), 100); };
    say(`DO 학습: 정상값 ${n.toLocaleString()}행 중 ${y.length.toLocaleString()}행 사용. 입력 센서: ${feats.join(', ')}, 시각`);
    const yt = pick(y, false), [m0, m] = await Promise.all([pool.run({ type: 'train', X: X.map(x => pick(x, false)), y: yt, opt: { iters: 300 } }, tk(0)), pool.run({ type: 'train', X: X.map(F), y: F(y), opt: { iters: 300 } }, tk(1))]);
    const yv = pick(y, true), Xv = X.map(x => pick(x, true)), mt = yt.reduce((a, v) => a + v, 0) / yt.length, mv = yv.reduce((a, v) => a + v, 0) / yv.length; let e = 0, b = 0, s = 0, q = 0; const row = new Float64Array(X.length);
    for (let i = 0; i < yv.length; i++) { for (let f = 0; f < X.length; f++) row[f] = Xv[f][i]; const z = C.predict(m0, row); e += Math.abs(z - yv[i]); b += Math.abs(mt - yv[i]); s += (z - yv[i]) ** 2; q += (mv - yv[i]) ** 2; }
    res.metrics = { mae: +(e / yv.length).toFixed(3), base: +(b / yv.length).toFixed(3), r2: +(1 - s / q).toFixed(3) }; say(`DO 예측 검증: 평균오차 ${res.metrics.mae}, 평균값으로만 채웠을 때 ${res.metrics.base}, R² ${res.metrics.r2}`); S.model = m; S.feats = feats;
  }
  if (!opt.zip) return res;
  // 4) 채우고 CSV로 압축
  await pool.broadcast({ type: 'set', s: S }); const outName = r => r;
  await each(opt.gap ? full : tables, opt.doFill ? 'DO 채우기' : '결과 만들기', async t => {
    try { const r = await pool.run({ type: 'fill', src: t.src, name: t.name, k: t.k }); if (r.doName) { t.cols[r.doName] = r.doV; t.doEst = r.doEst; const b = t.bad[r.doName]; if (b) for (let i = 0; i < b.length; i++) if (r.doEst[i]) b[i] = 0; }
      res.files.push({ name: outName(t.rel), ...r.file }); res.rows.push({ name: t.rel, rows: t.n, do: r.do, gen: 0, bad: r.faults }); }
    catch (e) { if (pool.dead) throw e; failed.push([t.rel, e.message]); }
  });
  // 5) 빈 파일
  if (opt.gap && empty.length) {
    const info = new Map(tables.map(t => [t, C.pathInfo(t.rel)])), cand = full.filter(t => t.time && t.time.some(v => v === v)); for (const t of cand) { t.day = C.floorDay(C.median(t.time.filter(v => v === v))); }
    const sets = new Map(); for (const t of empty) { const i = info.get(t); let L = cand.filter(c => info.get(c).site === i.site); if (!i.inName) { const s = L.filter(c => info.get(c).stem === i.stem); if (s.length) L = s; } const bad = !i.date ? '파일명이나 폴더명에서 날짜를 못 찾음' : !L.length ? '같은 지점에 학습할 데이터가 없음' : ''; if (bad) { failed.push([t.rel, bad]); const e = await C.pack(C.toCsv(t.header, [])); res.files.push({ name: t.rel, ...e }); res.rows.push({ name: t.rel, rows: 0, do: 0, gen: 0, bad: 0 }); continue; } const k = i.site + (i.inName ? '' : '\0' + i.stem); (sets.get(k) || sets.set(k, { L, E: [] }).get(k)).E.push(t); }
    ui.phase('빈 파일용 학습', 0); const jobs = [];
    for (const s of sets.values()) {
      const tot = s.L.reduce((a, t) => a + t.n, 0), p = Math.min(1, opt.cap / tot), ix = []; for (const t of s.L) for (let i = 0; i < t.n; i++) if (t.time[i] === t.time[i] && (p >= 1 || rnd() < p)) ix.push([t, i]);
      let t0 = Infinity; for (const t of s.L) t0 = Math.min(t0, t.day); s.models = {}; s.dec = {}; s.ints = {};
      const T = [0, 1, 2, 3].map(() => new Float32Array(ix.length)); ix.forEach(([t, i], r) => { const d = C.floorDay(t.time[i]), a = C.angle(t.time[i]); T[0][r] = (d - t0) / C.DAY; T[1][r] = (d / C.DAY + 3) % 7; T[2][r] = Math.sin(a); T[3][r] = Math.cos(a); });
      for (const c of new Set(s.L.flatMap(t => Object.keys(t.cols)))) { const keep = [], y = []; let int = true; ix.forEach(([t, i], r) => { const v = t.cols[c]?.[i]; if (v === v && v !== undefined) { keep.push(r); y.push(v); if (v % 1) int = false; } }); if (!y.length) continue; s.ints[c] = int; s.dec[c] = Math.max(...s.L.slice(0, 200).map(t => t.dec[c] || 0)); if (opt.doFill && C.kind(c) === 'do') s.dec[c] = Math.max(s.dec[c], opt.decimals); if (y.every(v => v === y[0])) { s.models[c] = { k: y[0] }; continue; } const id = Int32Array.from(keep); jobs.push(() => pool.run({ type: 'train', X: T.map(x => Float32Array.from(id, r => x[r])), y: Float32Array.from(y), opt: { iters: 200 } }).then(m => { s.models[c] = { ...m, t0 }; })); }
    }
    let d = 0; ui.tick(0, jobs.length || 1); await Promise.all(jobs.map(j => j().then(() => ui.tick(++d, jobs.length))));
    const L = [...sets.values()].flatMap(s => s.E.map(t => [s, t]));
    await each(L, '빈 파일 채우기', async ([s, t]) => {
      try { const i = info.get(t), y = i.date[0] || new Date(s.L[0].day).getUTCFullYear(), day = Date.UTC(y, i.date[1] - 1, i.date[2]), target = i.named ?? day; let b = null, bd = Infinity; for (const c of s.L) { const q = Math.abs((i.named != null ? info.get(c).named ?? c.day : c.day) - target); if (q < bd) { bd = q; b = c; } }
        const r = await pool.run({ type: 'gen', src: b.src, name: b.name, k: b.k, header: t.header, target, ref: info.get(b).named, minute: i.named != null, models: s.models, dec: s.dec, ints: s.ints });
        t.time = r.time; t.cols = r.cols; t.gen = true; t.bad = {}; t.n = r.n; res.files.push({ name: t.rel, ...r.file }); res.rows.push({ name: t.rel, rows: r.n, do: 0, gen: r.n, bad: 0 }); }
      catch (e) { if (pool.dead) throw e; failed.push([t.rel, e.message]); }
    });
  }
  const by = (a, b) => a.name < b.name ? -1 : 1; res.files.sort(by); res.rows.sort(by); return res;
}
