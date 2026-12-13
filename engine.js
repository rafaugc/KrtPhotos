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
    // de grande a pequeño: a igual puntuación se queda con el recuadro mayor (el piloto entero)
    for (const f of [0.55, 0.4, 0.28, 0.2, 0.15, 0.11, 0.08, 0.06, 0.045, 0.033, 0.025]) {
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
        if (s > best.score + 1e-6) best = { score: s, x: x / W, y: y / H, w: ww / W, h: hh / H };
      }
    }
    return best;
  }

  function scan(img, sig) { return scanMap(binMap(img), img.width, img.height, sig); }

  /* ---------- Dorsales: placas amarillas con dígitos oscuros ---------- */
  // Dos colores de placa: amarillo vivo (placa frontal) y amarillo-lima apagado (placa del volante, a la sombra).
  const PLATE = [
    (r, g, b) => { const mx = r > g ? r : g; return mx >= 95 && b <= 0.52 * mx && g >= r * 0.66 && g <= r * 1.4; },
    (r, g, b) => { const mx = r > g ? r : g; return mx >= 90 && b <= 0.72 * mx && mx - b >= 28 && g >= r * 0.66 && g <= r * 1.4; },
  ];
  const isDark = (r, g, b) => r < 100 && g < 100 && b < 110 && r + g + b < 255;

  /* Dígitos = píxeles oscuros que tienen color de placa a su izquierda y a su derecha. */
  function insideDark(data, w, h, tier) {
    const isP = PLATE[tier], pl = new Uint8Array(w * h); let plate = 0;
    for (let i = 0, p = 0; i < w * h; i++, p += 4) if (isP(data[p], data[p + 1], data[p + 2])) { pl[i] = 1; plate++; }
    const m = new Uint8Array(w * h); let n = 0;
    for (let y = 0; y < h; y++) {
      let f = -1, l = -1;
      for (let x = 0; x < w; x++) if (pl[y * w + x]) { if (f < 0) f = x; l = x; }
      for (let x = f; f >= 0 && x <= l; x++) {
        if (pl[y * w + x]) continue;
        const p = (y * w + x) * 4;
        if (isDark(data[p], data[p + 1], data[p + 2])) { m[y * w + x] = 1; n++; }
      }
    }
    return { mask: m, frac: n / (w * h), plate: plate / (w * h) };
  }

  function platesTier(img, tier) {
    const { data, width: W, height: H } = img, isP = PLATE[tier];
    const mask = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < W * H; i++, p += 4) if (isP(data[p], data[p + 1], data[p + 2])) mask[i] = 1;
    const seen = new Uint8Array(W * H), st = new Int32Array(W * H);
    let comps = [];
    for (let s = 0; s < W * H; s++) {
      if (!mask[s] || seen[s]) continue;
      let sp = 0; st[sp++] = s; seen[s] = 1;
      let x0 = W, x1 = 0, y0 = H, y1 = 0, cnt = 0;
      while (sp) {
        const i = st[--sp], x = i % W, y = (i / W) | 0; cnt++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; st[sp++] = i - 1; }
        if (x < W - 1 && mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; st[sp++] = i + 1; }
        if (y > 0 && mask[i - W] && !seen[i - W]) { seen[i - W] = 1; st[sp++] = i - W; }
        if (y < H - 1 && mask[i + W] && !seen[i + W]) { seen[i + W] = 1; st[sp++] = i + W; }
      }
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      if (cnt >= 25 && h >= 6 && w >= 6 && w < W * 0.4 && h < H * 0.5) comps.push({ x0, x1, y0, y1, cnt });
    }
    if (comps.length > 400) { comps.sort((a, b) => b.cnt - a.cnt); comps = comps.slice(0, 400); }
    // los dígitos parten la placa en trozos: unir los que están pegados
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let a = 0; a < comps.length; a++) for (let b = a + 1; b < comps.length; b++) {
        const A = comps[a], B = comps[b];
        const gap = Math.max(3, 0.3 * Math.max(A.y1 - A.y0 + 1, B.y1 - B.y0 + 1));
        const dx = Math.max(0, Math.max(A.x0, B.x0) - Math.min(A.x1, B.x1)), dy = Math.max(0, Math.max(A.y0, B.y0) - Math.min(A.y1, B.y1));
        const nw = Math.max(A.x1, B.x1) - Math.min(A.x0, B.x0), nh = Math.max(A.y1, B.y1) - Math.min(A.y0, B.y0);
        if (dx <= gap && dy <= gap * 0.5 && nw < W * 0.3 && nh < H * 0.35) {
          comps[a] = { x0: Math.min(A.x0, B.x0), x1: Math.max(A.x1, B.x1), y0: Math.min(A.y0, B.y0), y1: Math.max(A.y1, B.y1), cnt: A.cnt + B.cnt };
          comps.splice(b, 1); merged = true; break outer;
        }
      }
    }
    const out = [];
    for (const c of comps) {
      const w = c.x1 - c.x0 + 1, h = c.y1 - c.y0 + 1;
      if (h < 12 || w < 14) continue;
      const ar = w / h; if (ar < 0.6 || ar > 3.2) continue;
      const sub = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) { const o = ((c.y0 + y) * W + c.x0) * 4; sub.set(data.subarray(o, o + w * 4), y * w * 4); }
      const e = insideDark(sub, w, h, tier);
      if (e.frac < 0.06 || e.frac > 0.5 || e.plate < 0.25) continue;
      out.push({ x: c.x0 / W, y: c.y0 / H, w: w / W, h: h / H, px: h, tier });
    }
    return out;
  }

  /* Candidatas a placa en una foto (fracciones 0..1), las más grandes primero. */
  function findPlates(img, max) {
    const all = platesTier(img, 0).concat(platesTier(img, 1));
    all.sort((a, b) => b.px - a.px);
    const out = [];
    for (const p of all) {
      const dup = out.some((q) => {
        const ix = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x), iy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
        return ix > 0 && iy > 0 && ix * iy > 0.6 * Math.min(p.w * p.h, q.w * q.h) && p.tier === q.tier;
      });
      if (!dup) out.push(p);
      if (out.length >= (max || 12)) break;
    }
    return out;
  }

  /* Recorte de una placa -> imagen limpia para leer: dígitos negros sobre blanco, sin motas. */
  function digitImage(img, tier) {
    const { data, width: w, height: h } = img;
    const m = insideDark(data, w, h, tier).mask;
    const seen = new Uint8Array(w * h), st = new Int32Array(w * h);
    let x0 = w, x1 = 0, y0 = h, y1 = 0, kept = 0;
    for (let s = 0; s < w * h; s++) {
      if (!m[s] || seen[s]) continue;
      let sp = 0; st[sp++] = s; seen[s] = 1;
      const px = []; let cy0 = h, cy1 = 0, cx0 = w, cx1 = 0;
      while (sp) {
        const i = st[--sp], x = i % w, y = (i / w) | 0; px.push(i);
        if (y < cy0) cy0 = y; if (y > cy1) cy1 = y; if (x < cx0) cx0 = x; if (x > cx1) cx1 = x;
        if (x > 0 && m[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; st[sp++] = i - 1; }
        if (x < w - 1 && m[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; st[sp++] = i + 1; }
        if (y > 0 && m[i - w] && !seen[i - w]) { seen[i - w] = 1; st[sp++] = i - w; }
        if (y < h - 1 && m[i + w] && !seen[i + w]) { seen[i + w] = 1; st[sp++] = i + w; }
      }
      if (cy1 - cy0 + 1 < h * 0.35) { for (const i of px) m[i] = 0; }
      else { kept++; if (cx0 < x0) x0 = cx0; if (cx1 > x1) x1 = cx1; if (cy0 < y0) y0 = cy0; if (cy1 > y1) y1 = cy1; }
    }
    if (!kept || kept > 4) return null;
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const out = new Uint8Array(cw * ch).fill(255);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (m[(y0 + y) * w + x0 + x]) out[y * cw + x] = 0;
    return { data: out, width: cw, height: ch };
  }


  /* Umbrales medidos con la carpeta de Henakart del 13-12-2026 (211 fotos). */
  const SURE = 0.9, MAYBE = 0.65;
  function verdict(score) { return score >= SURE ? 'sure' : score >= MAYBE ? 'maybe' : 'no'; }

  root.KRT = { bin, binMap, makeBackground, addToBackground, learn, scanMap, scan, verdict, findPlates, digitImage, SURE, MAYBE, NB };
})(typeof window !== 'undefined' ? window : globalThis);
