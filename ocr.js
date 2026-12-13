/* KrtPhotos — lectores de dorsal. Dos motores gratuitos que funcionan en el navegador:
   - Tesseract (LSTM), sobre el recorte limpio en blanco y negro.
   - PaddleOCR (PP-OCRv4, vía ONNX Runtime): lector de dígitos y detector de texto en fotos.
   Un dorsal solo se da por leído cuando varias lecturas coinciden. */
(function (root) {
  const abs = (p) => new URL(p, location.href).href;
  // posiciones de los dígitos en el diccionario del modelo (ppocr_keys_v1); 0 = "nada"
  const DIG = { 25: '2', 26: '0', 27: '8', 29: '7', 93: '1', 94: '3', 631: '5', 632: '4', 933: '6', 1109: '9' };
  const DIG_KEYS = Object.keys(DIG).map(Number);
  const cnv = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };

  function toInput(imgData) {
    const { data, width: w, height: h } = imgData, n = w * h, f = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) { f[i] = data[i * 4 + 2] / 255; f[n + i] = data[i * 4 + 1] / 255; f[2 * n + i] = data[i * 4] / 255; }
    return new ort.Tensor('float32', f, [1, 3, h, w]);
  }

  let initP = null;
  /* Carga los motores (la primera vez descarga unos 35 MB; luego quedan en la caché del navegador). */
  function init(onStep) {
    if (initP) return initP;
    initP = (async () => {
      const L = { tess: null, det: null, rec: null };
      if (location.protocol === 'file:') return L;
      try {
        if (root.Tesseract) {
          onStep && onStep('Cargando lector 1 de 2…');
          L.tess = await Tesseract.createWorker('eng', 1, { workerPath: abs('vendor/worker.min.js'), corePath: abs('vendor/'), langPath: abs('vendor/lang'), gzip: true });
          await L.tess.setParameters({ tessedit_char_whitelist: '0123456789', tessedit_pageseg_mode: '7' });
        }
      } catch (e) { console.warn('Tesseract no disponible', e); L.tess = null; }
      try {
        if (root.ort) {
          onStep && onStep('Cargando lector 2 de 2…');
          ort.env.wasm.wasmPaths = abs('vendor/ort/'); ort.env.wasm.numThreads = 1;
          L.rec = await ort.InferenceSession.create(abs('vendor/ort/rec.onnx'), { executionProviders: ['wasm'] });
          L.det = await ort.InferenceSession.create(abs('vendor/ort/det.onnx'), { executionProviders: ['wasm'] });
        }
      } catch (e) { console.warn('PaddleOCR no disponible', e); L.rec = L.det = null; }
      return L;
    })();
    return initP;
  }

  /* PaddleOCR, restringido a dígitos. Devuelve {num, conf 0..100}. */
  async function paddleRead(L, src) {
    const h = 48, w = Math.max(16, Math.min(320, Math.round((src.width * h) / src.height)));
    const c = cnv(w, h), x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(src, 0, 0, w, h);
    const out = await L.rec.run({ [L.rec.inputNames[0]]: toInput(x.getImageData(0, 0, w, h)) });
    const o = out[L.rec.outputNames[0]], T = o.dims[1], C = o.dims[2];
    let txt = '', prev = -1, sum = 0, n = 0;
    for (let t = 0; t < T; t++) {
      const off = t * C; let best = 0, bp = o.data[off];
      for (const k of DIG_KEYS) { const p = o.data[off + k]; if (p > bp) { bp = p; best = k; } }
      if (best !== 0 && best !== prev) { txt += DIG[best]; sum += bp; n++; }
      prev = best;
    }
    return { num: txt, conf: n ? Math.round((100 * sum) / n) : 0 };
  }

  async function tessRead(L, src) {
    const r = await L.tess.recognize(src);
    return { num: String(r.data.text || '').replace(/\D/g, ''), conf: Math.round(r.data.confidence || 0) };
  }

  /* Detector de texto: cajas {x,y,w,h} en fracciones del lienzo. */
  async function detect(L, src) {
    const w = Math.max(32, Math.ceil(src.width / 32) * 32), h = Math.max(32, Math.ceil(src.height / 32) * 32);
    const c = cnv(w, h), x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, 0, 0, w, h);
    const out = await L.det.run({ [L.det.inputNames[0]]: toInput(x.getImageData(0, 0, w, h)) });
    const o = out[L.det.outputNames[0]], H = o.dims[2], W = o.dims[3];
    const m = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) if (o.data[i] > 0.3) m[i] = 1;
    const seen = new Uint8Array(W * H), st = new Int32Array(W * H), boxes = [];
    for (let s0 = 0; s0 < W * H; s0++) {
      if (!m[s0] || seen[s0]) continue;
      let sp = 0; st[sp++] = s0; seen[s0] = 1;
      let x0 = W, x1 = 0, y0 = H, y1 = 0, n = 0;
      while (sp) {
        const i = st[--sp], px = i % W, py = (i / W) | 0; n++;
        if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
        if (px > 0 && m[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; st[sp++] = i - 1; }
        if (px < W - 1 && m[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; st[sp++] = i + 1; }
        if (py > 0 && m[i - W] && !seen[i - W]) { seen[i - W] = 1; st[sp++] = i - W; }
        if (py < H - 1 && m[i + W] && !seen[i + W]) { seen[i + W] = 1; st[sp++] = i + W; }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (n < 12 || bh < 5 || bw < 5) continue;
      const ex = bh * 0.45; // el detector marca el texto algo encogido
      const X0 = Math.max(0, x0 - ex), Y0 = Math.max(0, y0 - ex), X1 = Math.min(W, x1 + 1 + ex), Y1 = Math.min(H, y1 + 1 + ex);
      boxes.push({ x: X0 / W, y: Y0 / H, w: (X1 - X0) / W, h: (Y1 - Y0) / H });
    }
    return boxes;
  }

  // los karts de alquiler llevan una o dos cifras; tres cifras casi siempre es una lectura falsa
  const norm = (s) => (s && s.length <= 2 ? String(+s) : '');

  /* Lee una placa ya localizada. color = recorte en color; bin = dígitos en negro sobre blanco.
     Devuelve {num, conf, votes} o null. Hace falta que coincidan dos lecturas. */
  async function readPlate(L, color, bin) {
    const votes = [];
    if (L.tess && bin) { try { const r = await tessRead(L, bin); if (r.num && r.conf >= 60) votes.push({ by: 'tesseract', num: norm(r.num), conf: r.conf }); } catch (e) { /* ilegible */ } }
    if (L.rec) {
      try { if (bin) { const r = await paddleRead(L, bin); if (r.num && r.conf >= 80) votes.push({ by: 'paddle-bn', num: norm(r.num), conf: r.conf }); } } catch (e) { /* ilegible */ }
      try { const r = await paddleRead(L, color); if (r.num && r.conf >= 80) votes.push({ by: 'paddle-color', num: norm(r.num), conf: r.conf }); } catch (e) { /* ilegible */ }
    }
    const tally = {};
    votes.forEach((v) => { if (!v.num) return; (tally[v.num] = tally[v.num] || []).push(v); });
    let best = null;
    for (const num in tally) {
      const vs = tally[num], need = L.rec ? 2 : 1; // sin PaddleOCR solo queda Tesseract
      if (vs.length < need) continue;
      const conf = Math.max(...vs.map((v) => v.conf));
      if (!best || vs.length > best.votes || (vs.length === best.votes && conf > best.conf)) best = { num, conf, votes: vs.length };
    }
    return best;
  }

  /* Busca dorsales alrededor del piloto. src = foto completa; win = recuadro del piloto (fracciones).
     Devuelve [{num, conf, x,y,w,h}] con la caja en fracciones de la foto. */
  async function readNearPilot(L, src, win) {
    if (!L.det || !L.rec) return [];
    const SW = src.width || src.naturalWidth, SH = src.height || src.naturalHeight;
    const rx = Math.max(0, win.x - 2.2 * win.w), ry = Math.max(0, win.y - 0.4 * win.h);
    const rw = Math.min(1 - rx, win.w * 5.4), rh = Math.min(1 - ry, win.h * 3.0);
    const sw = Math.round(rw * SW), sh = Math.round(rh * SH);
    if (sw < 40 || sh < 40) return [];
    const seen = {}, scalesDone = [];
    for (const target of [150, 210]) {
      const scale = Math.min(1, target / (win.w * SW), 1100 / Math.max(sw, sh));
      if (scalesDone.some((s) => Math.abs(s - scale) < 0.05)) continue;
      scalesDone.push(scale);
      const rc = cnv(Math.round(sw * scale), Math.round(sh * scale));
      rc.getContext('2d').drawImage(src, Math.round(rx * SW), Math.round(ry * SH), sw, sh, 0, 0, rc.width, rc.height);
      const boxes = await detect(L, rc);
      for (const b of boxes.slice(0, 10)) {
        const bw = Math.round(b.w * rc.width), bh = Math.round(b.h * rc.height);
        if (bh < 14 || bh > rc.height * 0.5 || bw > bh * 4) continue;
        const bc = cnv(bw, bh);
        bc.getContext('2d').drawImage(rc, Math.round(b.x * rc.width), Math.round(b.y * rc.height), bw, bh, 0, 0, bw, bh);
        const r = await paddleRead(L, bc);
        const num = norm(r.num);
        if (!num || r.conf < 85) continue;
        const box = { x: rx + b.x * rw, y: ry + b.y * rh, w: b.w * rw, h: b.h * rh };
        (seen[num] = seen[num] || []).push({ conf: r.conf, box });
      }
    }
    const out = [];
    for (const num in seen) {
      const vs = seen[num], conf = Math.max(...vs.map((v) => v.conf));
      if (conf >= 95 || vs.length >= 2) out.push(Object.assign({ num, conf, votes: vs.length }, vs[0].box));
    }
    return out;
  }

  root.KRTOCR = { init, readPlate, readNearPilot };
})(window);
