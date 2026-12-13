/* KrtPhotos — motor de reconocimiento por colores.
   Todo ocurre en el navegador: ninguna foto sale de tu dispositivo.

   Idea: de la foto de referencia se aprenden las "familias de color" del piloto
   (por ejemplo azul del mono, amarillo flúor, naranja del casco) y en qué franja
   del cuerpo aparece cada una (arriba el casco, abajo el mono). En cada foto se
   busca un recuadro que tenga esos mismos colores en las mismas franjas. */
(function (root) {
  const NB = 24 * 6; // 24 tonos x 3 brillos x 2 saturaciones
  const NONE = 255;
  const SLACK = 0.55; // tolerancia: la pose y la luz cambian de una foto a otra

  function bin(r, g, b) {
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const d = mx - mn;
    if (mx < 45 || d < 1) return NONE;
    const s = d / mx;
    if (s < 0.33) return NONE; // gris, blanco, asfalto
    let h;
    if (mx === r) h = ((g - b) / d + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    const hb = Math.floor(h * 4) % 24;
    const vb = mx < 110 ? 0 : mx < 185 ? 1 : 2;
    const sb = s < 0.6 ? 0 : 1;
    return hb * 6 + vb * 2 + sb;
  }

  function binMap(img) {
    const { data, width: W, height: H } = img;
    const m = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < W * H; i++, p += 4) m[i] = bin(data[p], data[p + 1], data[p + 2]);
    return m;
  }

  /* Fondo: qué colores son corrientes en esta carpeta (césped, cielo, vallas...). */
  function makeBackground() { return { sum: new Float64Array(NB), n: 0 }; }
  function addToBackground(bg, map) {
    const h = new Float64Array(NB);
    for (let i = 0; i < map.length; i++) if (map[i] !== NONE) h[map[i]]++;
    for (let k = 0; k < NB; k++) bg.sum[k] += h[k] / map.length;
    bg.n++;
  }

  /* Aprende la firma del piloto. box = recuadro {x,y,w,h} en fracciones (0..1) de la referencia. */
  function learn(refImg, bg, box, opts) {
    opts = opts || {};
    const Z = 3;
    const map = binMap(refImg);
    const W = refImg.width, H = refImg.height;
    const x0 = Math.max(0, Math.round(box.x * W)), x1 = Math.min(W, Math.round((box.x + box.w) * W));
    const y0 = Math.max(0, Math.round(box.y * H)), y1 = Math.min(H, Math.round((box.y + box.h) * H));
    if (x1 - x0 < 6 || y1 - y0 < 6) return { usable: false };
    const fg = new Float64Array(NB), out = new Float64Array(NB);
    let nf = 0, no = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const b = map[y * W + x];
      if (x >= x0 && x < x1 && y >= y0 && y < y1) { nf++; if (b !== NONE) fg[b]++; }
      else { no++; if (b !== NONE) out[b]++; }
    }
    const base = (k) => (bg && bg.n ? bg.sum[k] / bg.n : 0);
    const e = 0.002;
    // peso de cada tono: abunda en el piloto y escasea alrededor y en la carpeta
    const hm = new Float64Array(24);
    for (let k = 0; k < NB; k++) {
      const f = fg[k] / nf, o = no ? out[k] / no : 0;
      const w = Math.max(0, Math.log((f + e) / (Math.max(o, base(k)) + e)));
      if (w > 0.7 && f > 0.004) hm[Math.floor(k / 6)] += f * w;
    }
    // agrupar tonos vecinos en familias
    const hs = []; for (let h = 0; h < 24; h++) if (hm[h] > 0) hs.push(h);
    hs.sort((a, b) => hm[b] - hm[a]);
    const used = new Array(24).fill(false), fams = [];
    for (const h of hs) {
      if (used[h]) continue;
      const set = [h]; used[h] = true;
      let grew = true;
      while (grew) {
        grew = false;
        for (const g of hs) {
          if (used[g]) continue;
          if (set.some((x) => { const d = Math.abs(x - g); return Math.min(d, 24 - d) <= 1; })) { set.push(g); used[g] = true; grew = true; }
        }
      }
      let Q = 0, M = 0; const bins = [];
      for (const hh of set) {
        M += hm[hh];
        for (let j = 0; j < 6; j++) { const b = hh * 6 + j; if (base(b) > 0.008) continue; bins.push(b); Q += fg[b] / nf; }
      }
      if (Q >= 0.006) fams.push({ hues: set, bins, Q, M });
    }
    fams.sort((a, b) => b.M - a.M);
    const fam = fams.slice(0, opts.maxFam || 3);
    const idx = new Uint8Array(NB).fill(NONE);
    fam.forEach((f, i) => f.bins.forEach((b) => (idx[b] = i)));
    const K = fam.length;
    // ceñir el recuadro a donde están de verdad esos colores (por si se marcó con holgura)
    let tx0 = x0, tx1 = x1, ty0 = y0, ty1 = y1;
    if (K) {
      const cols = new Float64Array(x1 - x0), rows = new Float64Array(y1 - y0); let tot = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const b = map[y * W + x]; if (b !== NONE && idx[b] !== NONE) { cols[x - x0]++; rows[y - y0]++; tot++; } }
      const trim = (arr) => { let a = 0, s = 0; while (a < arr.length - 1 && s + arr[a] < tot * 0.02) s += arr[a++]; let b = arr.length, t = 0; while (b > a + 1 && t + arr[b - 1] < tot * 0.02) t += arr[--b]; return [a, b]; };
      if (tot > 30) { const cx = trim(cols), cy = trim(rows); tx0 = x0 + cx[0]; tx1 = x0 + cx[1]; ty0 = y0 + cy[0]; ty1 = y0 + cy[1]; }
      if (tx1 - tx0 < 6 || ty1 - ty0 < 6) { tx0 = x0; tx1 = x1; ty0 = y0; ty1 = y1; }
    }
    // cuánto de cada familia hay en cada franja (arriba / centro / abajo)
    const ent = [];
    for (let z = 0; z < Z; z++) {
      const ya = Math.round(ty0 + ((ty1 - ty0) * z) / Z), yb = Math.round(ty0 + ((ty1 - ty0) * (z + 1)) / Z);
      const c = new Float64Array(K); let n = 0;
      for (let y = ya; y < yb; y++) for (let x = tx0; x < tx1; x++) { n++; const b = map[y * W + x]; if (b !== NONE && idx[b] !== NONE) c[idx[b]]++; }
      for (let k = 0; k < K; k++) if (n && c[k] / n >= 0.012) ent.push([z, k, c[k] / n]);
    }
    return {
      idx, K, Z, ent, aspect: (ty1 - ty0) / (tx1 - tx0),
      tight: { x: tx0 / W, y: ty0 / H, w: (tx1 - tx0) / W, h: (ty1 - ty0) / H },
      families: fam.map((f) => ({ hue: f.hues[0] * 15 + 7, share: f.Q })),
      usable: K >= 2 && ent.length >= 2,
    };
  }

  /* Busca al piloto en una foto ya convertida con binMap. Devuelve 0..1 y dónde. */
  function scanMap(map, W, H, sig) {
    const W1 = W + 1, K = sig.K, Z = sig.Z, ent = sig.ent, E = ent.length, slack = sig.slack || SLACK;
    const I = [];
    for (let k = 0; k < K; k++) I.push(new Int32Array(W1 * (H + 1)));
    const row = new Int32Array(K);
    for (let y = 0; y < H; y++) {
      row.fill(0);
      for (let x = 0; x < W; x++) {
        const b = map[y * W + x];
        if (b !== NONE) { const g = sig.idx[b]; if (g !== NONE) row[g]++; }
        const o = (y + 1) * W1 + x + 1, up = y * W1 + x + 1;
        for (let k = 0; k < K; k++) I[k][o] = I[k][up] + row[k];
      }
    }
    let best = { score: 0, x: 0, y: 0, w: 0, h: 0 };
    for (const f of [0.025, 0.033, 0.045, 0.06, 0.08, 0.11, 0.15, 0.2, 0.28, 0.4, 0.55]) {
      const ww = Math.max(9, Math.round(W * f)), hh = Math.round(ww * sig.aspect);
      if (hh > H || hh < 6) continue;
      const st = Math.max(2, Math.round(ww / 6));
      for (let y = 0; y + hh <= H; y += st) for (let x = 0; x + ww <= W; x += st) {
        let p = 1;
        for (let e = 0; e < E; e++) {
          const z = ent[e][0], k = ent[e][1];
          const ya = y + Math.round((hh * z) / Z), yb = y + Math.round((hh * (z + 1)) / Z);
          const c = (I[k][yb * W1 + x + ww] - I[k][ya * W1 + x + ww] - I[k][yb * W1 + x] + I[k][ya * W1 + x]) / (ww * (yb - ya));
          const r = c / (slack * ent[e][2]);
          if (r < 1) p *= r;
          if (p === 0) break;
        }
        const s = Math.pow(p, 1 / E);
        if (s > best.score) best = { score: s, x: x / W, y: y / H, w: ww / W, h: hh / H };
      }
    }
    return best;
  }

  function scan(img, sig) { return scanMap(binMap(img), img.width, img.height, sig); }

  /* Umbrales medidos con la carpeta de Henakart del 13-12-2026 (211 fotos). */
  const SURE = 0.9, MAYBE = 0.65;
  function verdict(score) { return score >= SURE ? 'sure' : score >= MAYBE ? 'maybe' : 'no'; }

  root.KRT = { bin, binMap, makeBackground, addToBackground, learn, scanMap, scan, verdict, SURE, MAYBE, NB };
})(typeof window !== 'undefined' ? window : globalThis);
