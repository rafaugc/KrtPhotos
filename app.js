/* KrtPhotos — pantallas. El reconocimiento está en engine.js. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const IMG_RE = /\.(jpe?g|png|webp)$/i;
  const ANALYSIS_W = 1280, THUMB_W = 480, REF_W = 480;
  const STORE = 'krtphotos.karts.v1';

  const state = {
    karts: [{ num: '', ref: null, box: null }],
    active: 0,          // kart que se está editando
    items: [],          // {name, file, time}
    out: null,          // resultados: [{thumb, per:[{score,x,y,w,h,verdict,on}]}]
    showKart: 0,        // kart cuyos resultados se ven
    sigKarts: [],       // índices de karts que entraron en la búsqueda
    busy: false, cancel: false,
  };
  window.__krt = state;

  /* ---------- utilidades ---------- */
  let toastT;
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms || 4200);
  }
  const plural = (n, one, many) => (n === 1 ? one : many);
  /* Hora de la foto: del nombre si la lleva; la fecha del archivo solo vale en fotos elegidas del disco. */
  function timeOf(name, file, local) {
    const m = name.match(/(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
    return local && file && file.lastModified ? file.lastModified / 1000 : NaN;
  }
  async function decode(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file); } catch (e) { /* cae al método clásico */ }
    }
    return await new Promise((res, rej) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); res(im); };
      im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('No se pudo abrir ' + file.name)); };
      im.src = url;
    });
  }
  const stepA = document.createElement('canvas'), stepB = document.createElement('canvas');
  /* Reduce una imagen con calidad: a mitades sucesivas, para que no aparezcan motas de color falsas. */
  function drawTo(canvas, src, width) {
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
    const w = Math.min(width, sw), h = Math.max(1, Math.round((sh * w) / sw));
    let cur = src, cw = sw, ch = sh, flip = false;
    while (cw >= w * 2) {
      const t = flip ? stepB : stepA; flip = !flip;
      const nw = Math.ceil(cw / 2), nh = Math.ceil(ch / 2);
      t.width = nw; t.height = nh;
      const tc = t.getContext('2d'); tc.imageSmoothingEnabled = true; tc.imageSmoothingQuality = 'high';
      tc.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
      cur = t; cw = nw; ch = nh;
    }
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, w, h);
    return ctx;
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  /* ---------- lectores de dorsal (ocr.js) ---------- */
  const plateC = document.createElement('canvas'), digitC = document.createElement('canvas'), readC = document.createElement('canvas');
  /* Lee los dorsales visibles en una foto. src = foto a tamaño completo; img = la misma a tamaño de análisis;
     wins = recuadros de piloto alrededor de los que buscar con el detector de texto. */
  async function readPlates(L, src, img, wins) {
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight, reads = [];
    for (const p of KRT.findPlates(img, 10)) {
      const cw = Math.max(1, Math.round(p.w * sw)), ch = Math.max(1, Math.round(p.h * sh));
      const dh = Math.min(110, ch), dw = Math.max(1, Math.round((cw * dh) / ch));
      plateC.width = dw; plateC.height = dh;
      const pc = plateC.getContext('2d', { willReadFrequently: true });
      pc.drawImage(src, Math.round(p.x * sw), Math.round(p.y * sh), cw, ch, 0, 0, dw, dh);
      const d = KRT.digitImage(pc.getImageData(0, 0, dw, dh), p.tier);
      if (!d) continue;
      digitC.width = d.width; digitC.height = d.height;
      const id = new ImageData(d.width, d.height);
      for (let i = 0; i < d.data.length; i++) { const v = d.data[i]; id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
      digitC.getContext('2d').putImageData(id, 0, 0);
      const rh = 48, rw = Math.max(8, Math.round((d.width * rh) / d.height));
      readC.width = rw + 32; readC.height = rh + 32;
      const rc = readC.getContext('2d'); rc.fillStyle = '#fff'; rc.fillRect(0, 0, readC.width, readC.height);
      rc.drawImage(digitC, 16, 16, rw, rh);
      const r = await KRTOCR.readPlate(L, plateC, readC);
      if (r) reads.push({ num: r.num, conf: r.conf, x: p.x, y: p.y, w: p.w, h: p.h });
    }
    for (const w of wins || []) {
      try { for (const r of await KRTOCR.readNearPilot(L, src, w)) if (!reads.some((q) => q.num === r.num)) reads.push(r); } catch (e) { /* sin detector */ }
    }
    return reads;
  }

  /* ---------- karts guardados ---------- */
  function saveKarts() {
    try { localStorage.setItem(STORE, JSON.stringify(state.karts)); } catch (e) { /* sin almacenamiento: se sigue igual */ }
  }
  function loadKarts() {
    try {
      const k = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (Array.isArray(k) && k.length) state.karts = k.map((x) => ({ num: String(x.num || ''), ref: x.ref || null, box: x.box || null }));
    } catch (e) { /* se empieza de cero */ }
  }

  /* ---------- columna del kart ---------- */
  const refCanvas = $('refCanvas');
  function kart() { return state.karts[state.active]; }

  function renderKartTabs() {
    const el = $('kartTabs'); el.innerHTML = '';
    if (state.karts.length < 2) return;
    state.karts.forEach((k, i) => {
      const b = document.createElement('button');
      b.className = 'tab'; b.type = 'button'; b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(i === state.active));
      b.textContent = k.num || '?';
      b.onclick = () => { state.active = i; renderKart(); };
      el.appendChild(b);
    });
  }

  async function renderKart() {
    renderKartTabs();
    const k = kart();
    $('num').value = k.num;
    const has = !!k.ref;
    $('refEmpty').hidden = has; $('refStage').hidden = !has; $('refHelp').hidden = !has; $('refActions').hidden = !has;
    if (has) {
      const im = new Image();
      await new Promise((r) => { im.onload = r; im.onerror = r; im.src = k.ref; });
      drawTo(refCanvas, im, REF_W);
      if (!k.box) k.box = { x: 0.3, y: 0.15, w: 0.4, h: 0.6 };
      paintBox(); paintSwatches();
    }
    updateGo();
  }

  function paintBox() {
    const b = kart().box, el = $('refBox');
    if (!b) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.style.left = b.x * 100 + '%'; el.style.top = b.y * 100 + '%';
    el.style.width = b.w * 100 + '%'; el.style.height = b.h * 100 + '%';
  }

  function refImageData() {
    return refCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, refCanvas.width, refCanvas.height);
  }

  function paintSwatches() {
    const el = $('swatches'); el.innerHTML = '';
    const k = kart(); if (!k.ref || !k.box) return;
    const sig = KRT.learn(refImageData(), null, k.box);
    (sig.families || []).forEach((f) => {
      const i = document.createElement('i'); i.style.background = 'hsl(' + f.hue + ' 85% 50%)'; el.appendChild(i);
    });
    el.title = sig.usable ? 'Colores que buscará' : 'Pocos colores distintivos: ajusta el recuadro';
  }

  async function setRef(file) {
    if (!file || !/^image\//.test(file.type || 'image/')) { toast('Eso no parece una imagen.'); return; }
    try {
      const src = await decode(file);
      const c = document.createElement('canvas'); drawTo(c, src, REF_W);
      const k = kart(); k.ref = c.toDataURL('image/jpeg', 0.86); k.box = null;
      saveKarts(); await renderKart();
    } catch (e) { toast('No he podido abrir esa imagen. Prueba con un JPG o PNG.'); }
  }

  // recuadro del piloto
  (function boxDrag() {
    const stage = $('refStage'); let start = null;
    const pos = (ev) => { const r = stage.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) }; };
    stage.addEventListener('pointerdown', (ev) => { start = pos(ev); stage.setPointerCapture(ev.pointerId); ev.preventDefault(); });
    stage.addEventListener('pointermove', (ev) => {
      if (!start) return; const p = pos(ev);
      kart().box = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      paintBox();
    });
    const end = () => {
      if (!start) return; start = null;
      const b = kart().box;
      if (!b || b.w < 0.05 || b.h < 0.05) { kart().box = { x: 0.3, y: 0.15, w: 0.4, h: 0.6 }; paintBox(); toast('Recuadro demasiado pequeño: arrastra del casco a las rodillas.'); }
      paintSwatches(); saveKarts();
    };
    stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
  })();

  $('num').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 3);
    kart().num = e.target.value; saveKarts(); renderKartTabs(); updateGo();
  });
  $('refEmpty').addEventListener('click', () => $('refFile').click());
  $('refEmpty').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('refFile').click(); } });
  $('refChange').addEventListener('click', () => $('refFile').click());
  $('refFile').addEventListener('change', (e) => { if (e.target.files[0]) setRef(e.target.files[0]); e.target.value = ''; });
  $('addKart').addEventListener('click', () => {
    if (state.karts.length >= 6) { toast('Máximo 6 karts a la vez.'); return; }
    state.karts.push({ num: '', ref: null, box: null }); state.active = state.karts.length - 1; saveKarts(); renderKart(); $('num').focus();
  });
  document.addEventListener('paste', (e) => {
    const f = [...(e.clipboardData ? e.clipboardData.files : [])].find((x) => /^image\//.test(x.type));
    if (f) { e.preventDefault(); setRef(f); }
  });
  ['dragover', 'dragleave', 'drop'].forEach((t) => $('refEmpty').addEventListener(t, (e) => {
    e.preventDefault(); e.stopPropagation();
    $('refEmpty').classList.toggle('over', t === 'dragover');
    if (t === 'drop' && e.dataTransfer.files[0]) setRef(e.dataTransfer.files[0]);
  }));

  /* ---------- carga de fotos ---------- */
  function addFile(file, name, original) {
    const local = !name && !original;
    name = (name || file.name || '').split('/').pop();
    if (!IMG_RE.test(name) || name.startsWith('.')) return;
    state.items.push({ name, file, time: timeOf(name, file, local), original: original || null });
  }
  /* La foto a tamaño completo (en enlaces de Drive se descarga solo al guardar). */
  async function fullPhoto(it) { return it.original ? await it.original() : it.file; }
  /* Abre un zip según va llegando (del disco o de un enlace) sin esperar a tenerlo entero. */
  async function addZipStream(stream, onBytes) {
    const zs = new KRTZip.ZipStream((name) => {
      const base = name.split('/').pop();
      if (name.includes('__MACOSX') || base.startsWith('.') || !IMG_RE.test(base)) return null;
      const chunks = [];
      return { data: (d) => chunks.push(d), end: () => addFile(new File(chunks, base, { type: 'image/jpeg' }), base) };
    });
    const reader = stream.getReader(); let got = 0;
    for (;;) {
      if (state.cancel) { try { reader.cancel(); } catch (e) { /* ya cerrado */ } throw new Error('cancel'); }
      const { done, value } = await reader.read();
      if (done) { zs.push(null, true); break; }
      got += value.length; zs.push(value, false); if (onBytes) onBytes(got);
    }
  }
  async function addZip(file) {
    toast('Abriendo ' + file.name + '…', 60000);
    state.cancel = false;
    await addZipStream(file.stream());
  }

  /* ---------- fotos desde un enlace (Dropbox, Drive, zip o página con fotos) ---------- */
  const PROXY = 'https://krtphotos-proxy.rafaugc.workers.dev/?url=';
  const via = (u, opts) => fetch(PROXY + encodeURIComponent(u), opts);
  async function pool(list, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length && !state.cancel) { const k = i++; await fn(list[k], k); } }));
    if (state.cancel) throw new Error('cancel');
  }
  const mb = (b) => Math.round(b / 1e6);

  async function loadDropbox(url) {
    const u = new URL(url); u.searchParams.set('dl', '1');
    setProgress(0, 'Conectando con Dropbox…');
    const r = await via(u.href);
    if (!r.ok) throw new Error('Dropbox ha respondido ' + r.status + '. Comprueba que el enlace es público.');
    const type = r.headers.get('content-type') || '', total = +r.headers.get('content-length') || 0;
    if (/zip/.test(type)) {
      await addZipStream(r.body, (got) => setProgress(total ? got / total : 0, 'Descargando de Dropbox: ' + mb(got) + (total ? ' de ' + mb(total) : '') + ' MB · ' + state.items.length + ' fotos'));
    } else if (/image\//.test(type)) {
      const name = decodeURIComponent(u.pathname.split('/').pop() || 'foto.jpg');
      addFile(new File([await r.blob()], name, { type }), name);
    } else throw new Error('Ese enlace de Dropbox no es una carpeta ni una foto pública.');
  }

  async function loadDrive(url) {
    const m = url.match(/\/folders\/([\w-]{10,})/) || url.match(/[?&]id=([\w-]{10,})/);
    if (!m) throw new Error('No reconozco la carpeta en ese enlace de Drive. Usa el enlace de la carpeta compartida.');
    setProgress(0, 'Leyendo la carpeta de Drive…');
    const r = await via('https://drive.google.com/embeddedfolderview?id=' + m[1]);
    if (!r.ok) throw new Error('Drive ha respondido ' + r.status + '. La carpeta tiene que estar compartida con "cualquier persona con el enlace".');
    const html = await r.text();
    const files = [...html.matchAll(/id="entry-([\w-]+)"[\s\S]*?flip-entry-title">([^<]*)</g)].map((x) => ({ id: x[1], name: x[2].trim() })).filter((f) => IMG_RE.test(f.name));
    if (!files.length) throw new Error('No he encontrado fotos en esa carpeta de Drive (¿es pública? Las subcarpetas no se leen todavía).');
    let done = 0;
    await pool(files, 6, async (f) => {
      try {
        const t = await via('https://lh3.googleusercontent.com/d/' + f.id + '=w2048');
        if (t.ok) {
          const orig = async () => { const o = await via('https://drive.google.com/uc?export=download&id=' + f.id); if (!o.ok) throw new Error('Drive no ha entregado ' + f.name); return await o.blob(); };
          addFile(new File([await t.blob()], f.name, { type: 'image/jpeg' }), f.name, orig);
        }
      } catch (e) { /* foto no accesible: se salta */ }
      setProgress(++done / files.length, 'Trayendo fotos de Drive: ' + done + ' de ' + files.length);
    });
  }

  async function loadPage(url) {
    setProgress(0, 'Abriendo el enlace…');
    const r = await via(url);
    if (!r.ok) throw new Error('Esa página ha respondido ' + r.status + '.');
    const type = r.headers.get('content-type') || '', total = +r.headers.get('content-length') || 0;
    const final = r.headers.get('x-final-url') || url;
    if (/zip/.test(type) || /\.zip($|\?)/i.test(final)) {
      await addZipStream(r.body, (got) => setProgress(total ? got / total : 0, 'Descargando: ' + mb(got) + (total ? ' de ' + mb(total) : '') + ' MB'));
      return;
    }
    if (/image\//.test(type)) { const name = decodeURIComponent(new URL(final).pathname.split('/').pop() || 'foto.jpg'); addFile(new File([await r.blob()], name, { type }), name); return; }
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    const abs = (h) => { try { return new URL(h, final).href; } catch (e) { return ''; } };
    const isImg = (h) => /\.(jpe?g|png|webp)($|[?#])/i.test(h);
    const urls = new Map();
    // primero los enlaces a la foto grande; después las imágenes incrustadas
    doc.querySelectorAll('a[href]').forEach((a) => { const h = abs(a.getAttribute('href')); if (h && isImg(h)) urls.set(h, 1); });
    doc.querySelectorAll('img, source').forEach((im) => {
      const set = im.getAttribute('data-srcset') || im.getAttribute('srcset');
      let h = im.getAttribute('data-full') || im.getAttribute('data-large') || im.getAttribute('data-src') || im.getAttribute('data-lazy-src') || im.getAttribute('src') || '';
      if (set) { const best = set.split(',').map((x) => x.trim().split(/\s+/)).sort((a, b) => parseFloat(b[1] || 0) - parseFloat(a[1] || 0))[0]; if (best && best[0]) h = best[0]; }
      h = abs(h);
      const w = +im.getAttribute('width') || 0;
      if (h && isImg(h) && !(w && w < 200) && !/logo|icon|sprite|favicon|avatar|banner/i.test(h)) urls.set(h, 1);
    });
    const list = [...urls.keys()];
    if (list.length < 2) {
      const gated = doc.querySelector('input[type=password], form[id*=cceso], form[id*=ogin]');
      throw new Error(gated ? 'Esa galería pide pulsar un botón o iniciar sesión antes de mostrar las fotos. Ábrela tú en otra pestaña y usa el marcador "Enviar a KrtPhotos" (está explicado más abajo).' : 'No he encontrado fotos en esa página. Si las muestra al pulsar un botón o al desplazarse, no se pueden leer desde un enlace.');
    }
    let done = 0; const seen = {};
    await pool(list, 6, async (h) => {
      try {
        const f = await via(h);
        if (f.ok && /image\//.test(f.headers.get('content-type') || '')) {
          const b = await f.blob();
          if (b.size > 30000) { // descarta iconos y miniaturas diminutas
            let name = decodeURIComponent(new URL(h).pathname.split('/').pop() || 'foto.jpg');
            if (seen[name]) name = name.replace(/(\.\w+)$/, '-' + seen[name] + '$1'); seen[name] = (seen[name] || 0) + 1;
            addFile(new File([b], name, { type: b.type }), name);
          }
        }
      } catch (e) { /* foto no accesible: se salta */ }
      setProgress(++done / list.length, 'Trayendo fotos: ' + done + ' de ' + list.length);
    });
  }

  /* Lista de fotos enviada desde otra pestaña con el botón "Enviar a KrtPhotos". */
  async function loadList(urls, title) {
    if (state.busy) return;
    state.busy = true; state.cancel = false;
    dropResults(); state.items = [];
    $('drop').hidden = true; $('loaded').hidden = true; $('progress').hidden = false;
    let done = 0; const seen = {};
    try {
      await pool(urls, 8, async (h) => {
        try {
          let f = null;
          try { f = await fetch(h); if (!f.ok) f = null; } catch (e) { f = null; } // directo si la web lo permite
          if (!f) f = await via(h);
          if (f.ok) {
            const b = await f.blob();
            if (/image\//.test(b.type || f.headers.get('content-type') || '') && b.size > 30000) {
              let name = decodeURIComponent(new URL(h).pathname.split('/').pop() || 'foto.jpg');
              if (!IMG_RE.test(name)) name += '.jpg';
              if (seen[name]) name = name.replace(/(\.\w+)$/, '-' + seen[name] + '$1'); seen[name] = (seen[name] || 0) + 1;
              addFile(new File([b], name, { type: b.type || 'image/jpeg' }), name);
            }
          }
        } catch (e) { /* foto no accesible: se salta */ }
        setProgress(++done / urls.length, 'Trayendo fotos' + (title ? ' de "' + title.slice(0, 40) + '"' : '') + ': ' + done + ' de ' + urls.length);
      });
      state.items.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
      if (!state.items.length) toast('No he podido traer ninguna foto de esa página.', 8000);
    } catch (e) { if (e.message !== 'cancel') toast(e.message, 9000); }
    state.busy = false; $('progress').hidden = true;
    renderLoaded();
  }
  window.addEventListener('message', (e) => {
    const d = e.data && e.data.krtphotos;
    if (!d || !Array.isArray(d.urls)) return;
    try { e.source.postMessage('krtphotos-ok', e.origin); } catch (err) { /* la otra pestaña se cerró */ }
    if (state.gotList === d.urls.length + '|' + d.urls[0]) return; // el botón repite el envío hasta que contestamos
    state.gotList = d.urls.length + '|' + d.urls[0];
    const urls = [...new Set(d.urls.filter((u) => typeof u === 'string' && /^https?:\/\/[^\s]+$/i.test(u)))].slice(0, 3000);
    if (urls.length) loadList(urls, typeof d.title === 'string' ? d.title : '');
  });
  /* El botón para la barra de marcadores: recoge las fotos de la página que estés viendo y las manda aquí. */
  (function bookmarklet() {
    const code = "(()=>{const S=new Set(),add=u=>{try{u=new URL(u,location.href).href;if(/\\.(jpe?g|png|webp)($|[?#])/i.test(u))S.add(u)}catch(e){}};document.querySelectorAll('[data-bk-href]').forEach(a=>add(a.getAttribute('data-bk-href')));if(!S.size)document.querySelectorAll('a[href]').forEach(a=>add(a.href));if(S.size<3)document.querySelectorAll('img').forEach(i=>add(i.getAttribute('data-full')||i.getAttribute('data-src')||i.currentSrc||i.src));if(!S.size){alert('KrtPhotos: no veo fotos en esta página.');return}const O='" + location.origin + "',w=window.open('" + location.origin + location.pathname + "');if(!w){alert('KrtPhotos: el navegador ha bloqueado la ventana. Permite las ventanas emergentes en esta página.');return}const m={krtphotos:{urls:[...S],title:document.title}};const t=setInterval(()=>{try{w.postMessage(m,O)}catch(e){}},700);addEventListener('message',e=>{if(e.origin===O&&e.data==='krtphotos-ok')clearInterval(t)});setTimeout(()=>clearInterval(t),90000)})()";
    const a = $('bookmarklet');
    a.setAttribute('href', 'javascript:' + encodeURIComponent(code));
    a.addEventListener('click', (e) => { e.preventDefault(); toast('Este botón no se pulsa aquí: arrástralo a la barra de marcadores y púlsalo cuando estés en la galería.', 7000); });
  })();

  async function loadLink(raw) {
    let url = (raw || '').trim();
    if (!url) { toast('Pega primero el enlace.'); return; }
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    let host;
    try { host = new URL(url).hostname; } catch (e) { toast('Eso no parece un enlace.'); return; }
    if (state.busy) return;
    state.busy = true; state.cancel = false;
    const before = state.items.length;
    $('drop').hidden = true; $('loaded').hidden = true; $('progress').hidden = false;
    try {
      if (/(^|\.)dropbox\.com$/.test(host)) await loadDropbox(url);
      else if (/(^|\.)drive\.google\.com$/.test(host)) await loadDrive(url);
      else await loadPage(url);
      state.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      if (state.items.length === before) toast('No he encontrado fotos en ese enlace.', 8000);
    } catch (e) {
      if (e.message !== 'cancel') toast(/Failed to fetch|NetworkError/i.test(e.message) ? 'No he podido conectar. Comprueba tu conexión y el enlace.' : e.message, 9000);
    }
    state.busy = false; $('progress').hidden = true;
    renderLoaded();
  }

  async function walkEntry(entry, out) {
    if (entry.isFile) { await new Promise((res) => entry.file((f) => { out.push(f); res(); }, () => res())); return; }
    if (entry.isDirectory) {
      const rd = entry.createReader();
      for (;;) {
        const batch = await new Promise((res) => rd.readEntries(res, () => res([])));
        if (!batch.length) break;
        for (const e of batch) await walkEntry(e, out);
      }
    }
  }
  async function takeFiles(files) {
    const before = state.items.length;
    try {
      for (const f of files) {
        if (/\.zip$/i.test(f.name)) await addZip(f); else addFile(f);
      }
    } catch (e) { toast('No he podido abrir el zip. Descomprímelo y arrastra la carpeta.'); }
    state.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const added = state.items.length - before;
    if (!added) toast('No he encontrado fotos ahí (JPG, PNG o WebP).');
    else $('toast').hidden = true;
    renderLoaded();
  }
  function renderLoaded() {
    const n = state.items.length;
    $('drop').hidden = n > 0; $('loaded').hidden = n === 0 || state.busy || !!state.out;
    $('countPhotos').textContent = n; $('countLabel').textContent = plural(n, 'foto cargada', 'fotos cargadas');
    updateGo();
  }
  function readyKarts() { return state.karts.map((k, i) => ((k.ref && k.box) || k.num ? i : -1)).filter((i) => i >= 0); }
  function updateGo() {
    const ok = state.items.length > 0 && readyKarts().length > 0;
    $('go').disabled = !ok;
    $('go').textContent = readyKarts().length > 1 ? 'Buscar mis karts' : 'Buscar mi kart';
    const k0 = state.karts[readyKarts()[0]];
    $('goHint').textContent = !state.items.length ? '' : !ok ? 'Escribe tu dorsal o pega una foto de tu piloto.' : k0 && !(k0.ref && k0.box) ? 'Solo con el dorsal encontrará las fotos donde la placa se lea. Añade una foto de tu piloto para encontrar más.' : k0 && !k0.num ? 'Sin dorsal buscará solo por los colores del piloto.' : '';
  }

  $('linkGo').addEventListener('click', () => loadLink($('linkUrl').value));
  $('linkUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadLink($('linkUrl').value); } });
  $('pickFolder').addEventListener('click', () => $('folderInput').click());
  $('pickFiles').addEventListener('click', () => $('filesInput').click());
  $('folderInput').addEventListener('change', (e) => { takeFiles([...e.target.files]); e.target.value = ''; });
  $('filesInput').addEventListener('change', (e) => { takeFiles([...e.target.files]); e.target.value = ''; });
  const drop = $('drop');
  ['dragover', 'dragleave', 'drop'].forEach((t) => drop.addEventListener(t, async (e) => {
    e.preventDefault(); drop.classList.toggle('over', t === 'dragover');
    if (t !== 'drop') return;
    const out = [];
    const entries = [...(e.dataTransfer.items || [])].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
    if (entries.length) for (const en of entries) await walkEntry(en, out); else out.push(...e.dataTransfer.files);
    takeFiles(out);
  }));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  $('clearPhotos').addEventListener('click', resetPhotos);
  function dropResults() {
    if (state.out) state.out.forEach((o) => { if (o.thumb) URL.revokeObjectURL(o.thumb); (o.zoom || []).forEach((u) => u && URL.revokeObjectURL(u)); });
    state.out = null; $('results').hidden = true;
  }
  function resetPhotos() { dropResults(); state.items = []; renderLoaded(); }
  $('newPhotos').addEventListener('click', resetPhotos);
  $('rerun').addEventListener('click', () => { dropResults(); run(); });

  /* ---------- búsqueda ---------- */
  function setProgress(frac, text) { $('lapBar').style.width = Math.round(frac * 100) + '%'; $('progressText').textContent = text; }

  async function run() {
    const idxs = readyKarts();
    if (!idxs.length || !state.items.length || state.busy) return;
    state.busy = true; state.cancel = false;
    $('loaded').hidden = true; $('results').hidden = true; $('progress').hidden = false;
    const work = document.createElement('canvas'), small = document.createElement('canvas'), thumbC = document.createElement('canvas'), zoomC = document.createElement('canvas');
    try {
      // 1. colores corrientes de la carpeta (muestra repartida)
      const items = state.items, N = items.length;
      const bg = KRT.makeBackground();
      const step = Math.max(1, Math.floor(N / 40));
      for (let i = 0, d = 0; i < N; i += step, d++) {
        if (state.cancel) throw new Error('cancel');
        setProgress(0.08 * (i / N), 'Mirando la carpeta…');
        try { const src = await decode(items[i].file); const ctx = drawTo(small, src, 320); if (src.close) src.close(); KRT.addToBackground(bg, KRT.binMap(ctx.getImageData(0, 0, small.width, small.height))); } catch (e) { /* foto ilegible: se salta */ }
        if (d % 4 === 0) await tick();
      }
      // 2. firma de cada piloto
      const sigs = [], weakRef = [];
      const keepActive = state.active;
      for (const ki of idxs) {
        const kk = state.karts[ki];
        if (!(kk.ref && kk.box)) { sigs.push(null); continue; }
        state.active = ki; await renderKart();
        const sig = KRT.learn(refImageData(), bg, kk.box);
        if (!sig.usable && !kk.num) { state.active = ki; throw new Error('ref:?'); }
        if (!sig.usable) weakRef.push(kk.num);
        sigs.push(sig.usable ? sig : null);
      }
      const wantOcr = idxs.some((ki) => state.karts[ki].num);
      let ocr = null;
      if (wantOcr) { setProgress(0.08, 'Preparando los lectores de dorsal (la primera vez tarda más)…'); const L = await KRTOCR.init((t) => setProgress(0.08, t)); ocr = L.tess || L.rec ? L : null; }
      if (wantOcr && !ocr && sigs.every((s) => !s)) throw new Error('noocr');
      state.active = keepActive; await renderKart();
      // 3. foto a foto
      const out = [];
      for (let i = 0; i < N; i++) {
        if (state.cancel) throw new Error('cancel');
        setProgress(0.08 + 0.92 * (i / N), 'Foto ' + (i + 1) + ' de ' + N);
        const rec = { thumb: null, reads: [], per: sigs.map(() => ({ score: 0, x: 0, y: 0, w: 0, h: 0 })) };
        try {
          const src = await decode(items[i].file);
          const ctx = drawTo(work, src, ANALYSIS_W);
          const img = ctx.getImageData(0, 0, work.width, work.height);
          const map = KRT.binMap(img);
          rec.per = sigs.map((s) => (s ? KRT.scanMap(map, work.width, work.height, s) : { score: 0, x: 0, y: 0, w: 0, h: 0 }));
          rec.reads = ocr ? await readPlates(ocr, src, img, rec.per.filter((p) => p.score >= 0.6)) : [];
          rec.per.forEach((p, k) => {
            const num = state.karts[idxs[k]].num, hit = num && rec.reads.find((r) => r.num === String(+num));
            if (!hit) return;
            p.plate = true;
            if (p.score < KRT.MAYBE) { // sin coincidencia de colores: la lupa enseña la placa
              const s = Math.max(hit.w, hit.h * 0.6) * 3;
              p.x = Math.max(0, hit.x + hit.w / 2 - s / 2); p.w = s; p.h = hit.h * 3; p.y = Math.max(0, hit.y + hit.h / 2 - p.h * 0.62);
            }
          });
          rec.zoom = [];
          for (const p of rec.per) {
            if (!p.w) { rec.zoom.push(null); continue; }
            const W = work.width, H = work.height, side = Math.max(p.w * W, p.h * H) * 1.9;
            zoomC.width = zoomC.height = 200;
            const zc = zoomC.getContext('2d'); zc.fillStyle = '#24272C'; zc.fillRect(0, 0, 200, 200);
            zc.drawImage(work, (p.x + p.w / 2) * W - side / 2, (p.y + p.h / 2) * H - side / 2, side, side, 0, 0, 200, 200);
            rec.zoom.push(URL.createObjectURL(await new Promise((r) => zoomC.toBlob(r, 'image/jpeg', 0.8))));
          }
          drawTo(thumbC, work, THUMB_W);
          const blob = await new Promise((r) => thumbC.toBlob(r, 'image/jpeg', 0.74));
          rec.thumb = URL.createObjectURL(blob);
          if (src.close) src.close();
        } catch (e) { rec.bad = true; }
        out.push(rec);
        if (i % 2 === 0) await tick();
      }
      // 4. veredictos
      sigs.forEach((_, k) => {
        const num = state.karts[idxs[k]].num ? String(+state.karts[idxs[k]].num) : '';
        out.forEach((r) => {
          const p = r.per[k];
          // dorsales de OTROS karts leídos con claridad (un "5" suelto no cuenta contra el 25)
          const others = num ? (r.reads || []).filter((q) => q.num !== num && !num.includes(q.num) && q.conf >= 90) : [];
          p.nearOther = p.w > 0 && others.some((q) => { const cx = q.x + q.w / 2; return cx >= p.x - 1.5 * p.w && cx <= p.x + 2.5 * p.w && q.y >= p.y - 0.5 * p.h && q.y <= p.y + 3 * p.h; });
          let v = p.plate ? 'sure' : KRT.verdict(p.score);
          if (!p.plate) {
            if (v === 'sure' && others.length) v = 'maybe';        // se leen otros dorsales y no el tuyo: a revisar
            else if (v === 'maybe' && p.nearOther) v = 'no';        // el piloto parecido lleva otro dorsal
          }
          p.verdict = v;
        });
        // una foto pegada en el tiempo a una segura pasa a dudosa
        const sureTimes = out.map((r, i) => (r.per[k].verdict === 'sure' ? items[i].time : NaN)).filter((t) => !isNaN(t));
        out.forEach((r, i) => {
          const p = r.per[k];
          if (p.verdict === 'no' && !p.nearOther && (p.score >= 0.5 || !sigs[k]) && sureTimes.some((t) => Math.abs(t - items[i].time) <= 1)) p.verdict = 'maybe';
          p.on = p.verdict === 'sure';
        });
      });
      state.out = out; state.sigKarts = idxs; state.showKart = 0; state.ocrOn = !!ocr; state.colorOn = sigs.map((s) => !!s);
      if (wantOcr && !ocr) toast('No he podido cargar el lector de dorsales: he buscado solo por colores.', 8000);
      else if (weakRef.length) toast('La foto de referencia del kart ' + weakRef.join(', ') + ' tiene pocos colores distintivos: he buscado solo por el dorsal.', 8000);
      $('progress').hidden = true; state.busy = false;
      renderResults();
    } catch (e) {
      state.busy = false; $('progress').hidden = true;
      if (String(e.message).startsWith('ref:')) toast('La foto de referencia tiene pocos colores distintivos. Ajusta el recuadro al piloto o usa otra foto.', 8000);
      else if (e.message === 'noocr') toast('No he podido cargar el lector de dorsales. Añade una foto de tu piloto para buscar por colores.', 8000);
      else if (e.message !== 'cancel') toast('Algo ha fallado al analizar las fotos: ' + e.message, 8000);
      renderLoaded();
    }
  }
  $('go').addEventListener('click', run);
  $('cancel').addEventListener('click', () => { state.cancel = true; });

  /* ---------- resultados ---------- */
  function shot(i, k) {
    const it = state.items[i], r = state.out[i], p = r.per[k];
    const b = document.createElement('button');
    b.className = 'shot'; b.type = 'button'; b.setAttribute('aria-pressed', String(!!p.on));
    b.setAttribute('aria-label', it.name);
    const im = document.createElement('img'); im.className = 'full'; im.loading = 'lazy'; im.alt = '';
    if (r.thumb) im.src = r.thumb;
    const z = document.createElement('img'); z.className = 'zoom'; z.loading = 'lazy'; z.alt = '';
    if (r.zoom && r.zoom[k]) z.src = r.zoom[k]; else z.hidden = true;
    const name = document.createElement('span'); name.className = 'name'; name.textContent = it.name;
    const t = document.createElement('span'); t.className = 'tick'; t.textContent = '✓';
    const big = document.createElement('a'); big.className = 'big'; big.textContent = 'ver'; big.href = '#'; big.target = '_blank'; big.rel = 'noopener';
    big.addEventListener('click', (e) => { e.stopPropagation(); big.href = URL.createObjectURL(it.file); });
    const chips = document.createElement('span'); chips.className = 'chips';
    const mine = String(+(state.karts[state.sigKarts[k]].num || 0));
    [...new Set((r.reads || []).map((x) => x.num))].slice(0, 4).forEach((n) => { const c = document.createElement('i'); c.textContent = n; if (n === mine) c.className = 'hit'; chips.appendChild(c); });
    b.append(im, z, name, t, big, chips);
    b.addEventListener('click', (e) => { if (e.target === big) return; p.on = !p.on; b.setAttribute('aria-pressed', String(p.on)); countSel(); });
    return b;
  }
  function chosen(k) { return state.out.map((r, i) => (r.per[k].on ? i : -1)).filter((i) => i >= 0); }
  function countSel() { $('nSel').textContent = chosen(state.showKart).length; }
  function renderResults() {
    const k = state.showKart, out = state.out;
    $('results').hidden = false;
    const nPlate = out.filter((r) => r.per[k].plate).length;
    $('scanned').textContent = out.length + plural(out.length, ' foto analizada', ' fotos analizadas') + (state.ocrOn && state.karts[state.sigKarts[k]].num ? ' · dorsal ' + state.karts[state.sigKarts[k]].num + ' leído en ' + nPlate : '');
    const tabs = $('resultTabs'); tabs.innerHTML = '';
    if (state.sigKarts.length > 1) state.sigKarts.forEach((ki, j) => {
      const b = document.createElement('button'); b.className = 'tab'; b.type = 'button'; b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(j === k)); b.textContent = state.karts[ki].num || '?';
      b.onclick = () => { state.showKart = j; renderResults(); };
      tabs.appendChild(b);
    });
    const by = { sure: [], maybe: [], no: [] };
    out.forEach((r, i) => by[r.per[k].verdict].push(i));
    const rank = (i) => (out[i].per[k].plate ? 2 : 0) + out[i].per[k].score;
    ['maybe', 'sure'].forEach((v) => by[v].sort((a, b) => rank(b) - rank(a)));
    const fill = (id, list) => { const g = $(id); g.innerHTML = ''; const f = document.createDocumentFragment(); list.forEach((i) => f.appendChild(shot(i, k))); g.appendChild(f); };
    fill('gridSure', by.sure); fill('gridMaybe', by.maybe); fill('gridNo', by.no);
    $('nSure').textContent = by.sure.length; $('nMaybe').textContent = by.maybe.length; $('nNo').textContent = by.no.length;
    $('emptySure').hidden = by.sure.length > 0;
    const w = $('warn');
    if (state.colorOn[k] && out.length >= 12 && by.sure.length > out.length * 0.35) {
      w.hidden = false;
      w.textContent = 'Han salido demasiadas "seguras": la referencia no distingue bien a tu piloto. Ajusta el recuadro solo al piloto o usa una foto con más luz, y vuelve a buscar.';
    } else w.hidden = true;
    countSel();
  }
  document.querySelectorAll('[data-all]').forEach((b) => b.addEventListener('click', () => {
    const k = state.showKart, v = b.dataset.all;
    const list = state.out.filter((r) => r.per[k].verdict === v);
    const anyOn = list.some((r) => r.per[k].on);
    list.forEach((r) => (r.per[k].on = !anyOn));
    b.textContent = anyOn ? 'Elegir todas' : 'Quitar todas';
    renderResults();
  }));

  /* ---------- guardar ---------- */
  function kartLabel() { const n = state.karts[state.sigKarts[state.showKart]].num; return 'Kart ' + (n || 'sin dorsal'); }
  function selFiles() { return chosen(state.showKart).map((i) => state.items[i]); }
  function needSel() { const s = selFiles(); if (!s.length) toast('Elige al menos una foto.'); return s; }

  $('saveZip').addEventListener('click', async () => {
    const sel = needSel(); if (!sel.length) return;
    toast('Preparando el zip…', 60000);
    try {
      const chunks = [];
      const done = new Promise((res, rej) => {
        const zip = new fflate.Zip((err, chunk, final) => { if (err) rej(err); else { chunks.push(chunk); if (final) res(); } });
        (async () => {
          const seen = {};
          for (const it of sel) {
            let name = it.name; if (seen[name]) name = name.replace(/(\.\w+)$/, ' (' + seen[it.name] + ')$1'); seen[it.name] = (seen[it.name] || 0) + 1;
            const f = new fflate.ZipPassThrough(kartLabel() + '/' + name);
            zip.add(f); f.push(new Uint8Array(await (await fullPhoto(it)).arrayBuffer()), true);
          }
          zip.end();
        })().catch(rej);
      });
      await done;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(chunks, { type: 'application/zip' }));
      a.download = kartLabel() + ' - KrtPhotos.zip';
      document.body.appendChild(a); a.click(); a.remove();
      toast(sel.length + plural(sel.length, ' foto descargada', ' fotos descargadas') + ' en un zip.');
    } catch (e) { toast('No he podido crear el zip: ' + e.message, 8000); }
  });

  if (window.showDirectoryPicker) {
    $('saveFolder').hidden = false;
    $('saveFolder').addEventListener('click', async () => {
      const sel = needSel(); if (!sel.length) return;
      try {
        const root = await window.showDirectoryPicker({ mode: 'readwrite' });
        const dir = await root.getDirectoryHandle(kartLabel(), { create: true });
        for (const it of sel) { const fh = await dir.getFileHandle(it.name, { create: true }); const w = await fh.createWritable(); await w.write(await fullPhoto(it)); await w.close(); }
        toast(sel.length + plural(sel.length, ' foto guardada', ' fotos guardadas') + ' en la carpeta "' + kartLabel() + '".');
      } catch (e) { if (e.name !== 'AbortError') toast('No he podido guardar en esa carpeta: ' + e.message, 8000); }
    });
  }
  if (navigator.canShare && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    $('saveShare').hidden = false;
    $('saveShare').addEventListener('click', async () => {
      const sel = needSel(); if (!sel.length) return;
      const files = [];
      for (const it of sel) { const b = await fullPhoto(it); files.push(new File([b], it.name, { type: b.type || 'image/jpeg' })); }
      if (!navigator.canShare({ files })) { toast('Este dispositivo no deja compartir tantas fotos a la vez. Usa "Descargar zip".'); return; }
      try { await navigator.share({ files, title: kartLabel() }); } catch (e) { /* cancelado */ }
    });
  }

  /* ---------- colores (los mismos fondos y resaltes que KartRank, y la misma clave guardada) ---------- */
  (function tema() {
    const F = { carbon: ['Carbón', '#0c0d10', '#14161b'], azul: ['Azul noche', '#0a0f1c', '#111a2b'], pizarra: ['Pizarra', '#1c1f25', '#252931'], verde: ['Verde boxes', '#08130f', '#0f1d17'], burdeos: ['Burdeos', '#150a0d', '#1f1015'], negro: ['Negro total', '#000000', '#0b0b0d'], claro: ['Claro (alto contraste)', '#f2f3f5', '#ffffff'] };
    const R = { amarillo: ['Amarillo', '#ffd23f'], naranja: ['Naranja', '#ff7a1a'], cian: ['Cian', '#22d3ee'], azul: ['Azul', '#5b9bff'], verde: ['Verde', '#1fbf5b'], rosa: ['Rosa', '#ff5fa8'], blanco: ['Blanco', '#f2f4f8'], amarillof: ['Amarillo flúor', '#e8ff00', 1], verdef: ['Verde flúor', '#39ff14', 1], azulf: ['Azul flúor', '#0096ff', 1], turquesaf: ['Turquesa flúor', '#00ffd0', 1], naranjaf: ['Naranja flúor', '#ff5f00', 1], rojof: ['Rojo intenso', '#ff1f4b', 1], rosaf: ['Rosa flúor', '#ff2fb0', 1], magentaf: ['Magenta', '#f000ff', 1], violetaf: ['Violeta eléctrico', '#a259ff', 1] };
    let T = { f: 'azul', r: 'amarillof' };
    try { Object.assign(T, JSON.parse(localStorage.getItem('blr_tema') || 'null') || {}); } catch (e) { /* sin almacenamiento */ }
    const pop = $('temaPop'), btn = $('temaBtn');
    function apply(t) {
      if (!F[t.f]) t.f = 'azul'; if (!R[t.r]) t.r = 'amarillof';
      T = { f: t.f, r: t.r };
      try { localStorage.setItem('blr_tema', JSON.stringify(T)); } catch (e) { /* sin almacenamiento */ }
      const h = document.documentElement; h.dataset.fondo = T.f; h.dataset.resalte = T.r;
      document.querySelectorAll('meta[name=theme-color]').forEach((m) => (m.content = F[T.f][1]));
      document.querySelectorAll('meta[name=apple-mobile-web-app-status-bar-style]').forEach((m) => (m.content = T.f === 'claro' ? 'default' : 'black-translucent'));
      $('temaSw').style.background = 'linear-gradient(135deg,' + F[T.f][2] + ' 50%,' + R[T.r][1] + ' 50%)';
      if (!pop.hidden) paint();
    }
    function chip(kind, k, label, color, on) {
      return '<button type="button" class="tchip' + (on ? ' on' : '') + '" data-' + kind + '="' + k + '"><span class="sw" style="background:' + color + '"></span>' + label + '</button>';
    }
    function paint() {
      const neg = (k) => T.f === 'claro' && k === 'blanco';
      const res = (fluor) => Object.entries(R).filter(([, v]) => !!v[2] === fluor).map(([k, v]) => chip('tr', k, neg(k) ? 'Negro' : v[0], neg(k) ? '#111318' : v[1], T.r === k)).join('');
      pop.innerHTML = '<h4>Fondo</h4><div class="row">' + Object.entries(F).map(([k, v]) => chip('tf', k, v[0], v[2], T.f === k)).join('') + '</div>' +
        '<h4>Resalte · clásicos</h4><div class="row">' + res(false) + '</div>' +
        '<h4>Resalte · flúor e intensos</h4><div class="row">' + res(true) + '</div>' +
        '<div class="mini">Se guarda en este navegador. Son los mismos colores que KartRank.</div>';
      pop.querySelectorAll('[data-tf]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); apply({ f: b.dataset.tf, r: T.r }); }));
      pop.querySelectorAll('[data-tr]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); apply({ f: T.f, r: b.dataset.tr }); }));
    }
    btn.onclick = (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; if (!pop.hidden) paint(); };
    pop.onclick = (e) => e.stopPropagation();
    document.addEventListener('click', () => { pop.hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') pop.hidden = true; });
    apply(T);
  })();

  /* ---------- arranque ---------- */
  loadKarts(); renderKart(); renderLoaded();
})();
