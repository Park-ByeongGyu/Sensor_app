/* 파일 읽기·채우기·학습을 나눠 맡는 작업자 */
importScripts('core.js');
const C = Core, f32 = a => Float32Array.from(a);
let S = {};                              // 공통 설정: med, extra, doMin, doCol, model, feats, decimals ...
const job = {
  set(m) { S = m.s; return {}; },
  /** 1차: 숫자만 뽑아 보냄 */
  async read({ src, name }) {
    const out = [];
    for (const [k, t] of (await C.readTables(src, name)).entries()) {
      const ti = C.findTime(t), n = t.rows.length, r = { k, suffix: t.suffix, header: t.header, n, ti, cols: {}, dec: {} };
      if (n && ti >= 0) r.time = Float64Array.from(t.rows, x => C.parseTime(x[ti] ?? ''));
      const at = h => t.header.indexOf(h), g = at('데이터구분'), d = at('DO_보정여부'), b = at('센서고장'); r.done = g >= 0;
      if (g >= 0 && n) r.gen = t.rows[0][g] === '생성';
      if (d >= 0) r.doEst = Uint8Array.from(t.rows, x => +(C.toNum(x[d]) === 1));
      t.header.forEach((h, i) => {
        if (!n || i === ti || !h || C.META.has(h.toLowerCase()) || C.MARKS.has(h)) return;
        const v = C.column(t, i); let ok = 0; for (const x of v) if (x === x) ok++;
        let rec = null; if (b >= 0) { const pre = h + '='; t.rows.forEach((x, q) => { if ((x[b] || '').split('; ').some(y => y.startsWith(pre)) && !(r.doEst && C.kind(h) === 'do' && r.doEst[q])) (rec ||= new Uint8Array(n))[q] = 1; }); }
        if (ok / n < .5 && !rec) return; r.cols[h] = f32(v); if (rec) (r.rec ||= {})[h] = rec;
        let m = 0; for (let q = 0; q < n; q += Math.ceil(n / 50)) { const s = (t.rows[q][i] || '').trim(), p = s.indexOf('.'); if (p >= 0) m = Math.max(m, s.length - p - 1); } r.dec[h] = Math.min(m, 6);
      });
      out.push(r);
    }
    return out;
  },
  /** 2차: 고장값 빼기 → DO 채우기 → CSV 압축 */
  async fill({ src, name, k }) {
    const t = (await C.readTables(src, name))[k], n = t.rows.length, H = [...t.header], ti = C.findTime(t), out = { bad: {}, faults: 0, do: 0 }, note = new Array(n).fill(''), nums = {};
    t.header.forEach((h, i) => {
      if (i === ti || !h || C.META.has(h.toLowerCase()) || C.MARKS.has(h)) return; const v = C.column(t, i), b = C.faultMask(h, v, S.med, S.extra, S.doFill ? null : S.doMin); nums[h] = v;
      if (b) { out.bad[h] = b; for (let r = 0; r < n; r++) if (b[r]) { note[r] += (note[r] ? '; ' : '') + h + '=' + t.rows[r][i].trim(); v[r] = NaN; t.rows[r][i] = ''; } }
    });
    if (Object.keys(out.bad).length) { let q = H.indexOf('센서고장'); if (q < 0) { q = H.length; H.push('센서고장'); } t.rows.forEach((r, i) => { r[q] = note[i] || r[q] || ''; if (note[i]) out.faults++; }); }
    const di = C.findDo(t.header, S.doCol);
    if (S.doFill && S.model && di >= 0) {
      const h = t.header[di], v = nums[h] || C.column(t, di), raw = t.rows.map(r => r[di] ?? ''), est = new Uint8Array(n), fx = S.feats.map(f => nums[f]), x = new Float64Array(S.feats.length + 2), F = S.feats.length;
      for (let r = 0; r < n; r++) if (v[r] !== v[r] || v[r] <= S.doMin || (S.doMax != null && v[r] > S.doMax)) {
        est[r] = 1; out.do++; for (let f = 0; f < F; f++) x[f] = fx[f] ? Math.fround(fx[f][r]) : NaN; const a = ti >= 0 ? C.angle(C.parseTime(t.rows[r][ti] ?? '')) : NaN; x[F] = Math.fround(Math.sin(a)); x[F + 1] = Math.fround(Math.cos(a));
        v[r] = +Math.max(0, C.predict(S.model, x)).toFixed(S.decimals); t.rows[r][di] = String(v[r]);
      }
      const a = H.length; H.push('DO_원본', 'DO_보정여부'); t.rows.forEach((r, i) => { r[a] = raw[i]; r[a + 1] = String(est[i]); }); out.doName = h; out.doV = f32(v); out.doEst = est;
    }
    if (S.gap && ti >= 0 && !t.header.includes('데이터구분')) { const a = H.length; H.push('데이터구분'); t.rows.forEach(r => { r[a] = '측정'; }); }
    out.file = await C.pack(C.toCsv(H, t.rows)); return out;
  },
  train({ X, y, opt }) { return C.train(X, y, { ...opt, tick: (i, n) => postMessage({ tick: i, of: n }) }); },
  /** 빈 파일 만들기 */
  async gen({ src, name, k, header, target, ref, minute, models, dec, ints }) {
    const t = (await C.readTables(src, name))[k], ti = C.findTime(t), H = (header.length ? header : t.header).filter(h => !C.MARKS.has(h)), tn = t.header[ti], n = t.rows.length, ts = new Float64Array(n);
    let sec = false; for (let r = 0; r < n; r++) { const v = C.parseTime(t.rows[r][ti] ?? ''); ts[r] = minute && ref != null ? target + (v - ref) : C.floorDay(target) + (v - C.floorDay(v)); if (ts[r] === ts[r] && Math.floor(ts[r] / 1000) % 60) sec = true; }
    const cols = {}, res = { time: ts, cols, n };
    for (const h of H) if (models[h]) { const m = models[h], v = new Float32Array(n), x = [0, 0, 0, 0]; for (let r = 0; r < n; r++) { if (m.k !== undefined) { v[r] = m.k; continue; } const a = C.angle(ts[r]), d = C.floorDay(ts[r]); x[0] = (d - m.t0) / C.DAY; x[1] = (d / C.DAY + 3) % 7; x[2] = Math.fround(Math.sin(a)); x[3] = Math.fround(Math.cos(a)); v[r] = +C.predict(m, x).toFixed(ints[h] ? 0 : dec[h] ?? 3); } cols[h] = v; }
    const ix = H.map(h => t.header.indexOf(h)), rows = []; for (let r = 0; r < n; r++) { const d = new Date(ts[r]); rows.push([...H.map((h, i) => h === tn ? (ts[r] === ts[r] ? `${C.ymd(ts[r])} ${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}` + (sec ? ':' + String(d.getUTCSeconds()).padStart(2, '0') : '') : '') : cols[h] ? String(+cols[h][r].toFixed(ints[h] ? 0 : dec[h] ?? 3)) : ix[i] >= 0 ? t.rows[r][ix[i]] ?? '' : ''), '생성']); }
    res.file = await C.pack(C.toCsv([...H, '데이터구분'], rows)); return res;
  },
};
onmessage = async e => { try { postMessage({ ok: await job[e.data.type](e.data) }); } catch (x) { postMessage({ err: x.message || String(x) }); } };
