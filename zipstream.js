/* KrtPhotos — lector de zip "al vuelo".
   Lee un zip según va llegando (del disco o de un enlace) sin esperar a tenerlo entero.
   Hace falta uno propio porque los zip que genera Dropbox no dicen el tamaño de cada foto
   por adelantado: hay que encontrar dónde acaba cada una y comprobar que la marca es real. */
(function (root) {
  const SIG_LOCAL = 0x04034b50, SIG_DESC = 0x08074b50, SIG_CENTRAL = 0x02014b50, SIG_END = 0x06054b50;
  const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
  const u16 = (b, i) => b[i] | (b[i + 1] << 8);
  const isSig = (v) => v === SIG_LOCAL || v === SIG_CENTRAL || v === SIG_END;

  /* onEntry(nombre) -> null para saltarla, o {data(trozo), end()} para recibirla. */
  function ZipStream(onEntry) {
    let buf = new Uint8Array(0), state = 'header', cur = null, finished = false;
    const dec = new TextDecoder();

    function append(chunk) {
      if (!buf.length) { buf = chunk; return; }
      const n = new Uint8Array(buf.length + chunk.length); n.set(buf, 0); n.set(chunk, buf.length); buf = n;
    }
    function emit(bytes) {
      if (!bytes.length) return;
      cur.consumed += bytes.length;
      if (!cur.sink) return;
      if (cur.inflate) cur.inflate.push(bytes.slice(), false); else cur.sink.data(bytes.slice());
    }
    function endEntry() {
      if (cur.sink) { if (cur.inflate) cur.inflate.push(new Uint8Array(0), true); cur.sink.end(); }
      cur = null; state = 'header';
    }

    function step() {
      if (state === 'done') return false;
      if (state === 'header') {
        if (buf.length < 4) return false;
        const sig = u32(buf, 0);
        if (sig === SIG_CENTRAL || sig === SIG_END) { state = 'done'; finished = true; return false; }
        if (sig !== SIG_LOCAL) throw new Error('El zip no es válido o está dañado.');
        if (buf.length < 30) return false;
        const flags = u16(buf, 6), method = u16(buf, 8), nl = u16(buf, 26), el = u16(buf, 28);
        if (buf.length < 30 + nl + el) return false;
        let csize = u32(buf, 18);
        const name = dec.decode(buf.subarray(30, 30 + nl));
        const dd = !!(flags & 8);
        if (!dd && csize === 0xffffffff) { // zip64: el tamaño real va en el campo extra
          let p = 30 + nl; const endX = p + el;
          while (p + 4 <= endX) { const id = u16(buf, p), sz = u16(buf, p + 2); if (id === 1 && sz >= 16) { csize = u32(buf, p + 12) + u32(buf, p + 16) * 4294967296; break; } p += 4 + sz; }
        }
        if (flags & 1) throw new Error('El zip está protegido con contraseña.');
        if (method !== 0 && method !== 8) throw new Error('El zip usa una compresión que no sé abrir.');
        buf = buf.subarray(30 + nl + el);
        cur = { name, method, dd, left: dd ? -1 : csize, consumed: 0, sink: name.endsWith('/') ? null : onEntry(name), inflate: null };
        if (cur.sink && method === 8) { const sink = cur.sink; cur.inflate = new fflate.Inflate((d) => { if (d && d.length) sink.data(d); }); }
        state = 'data';
        return true;
      }
      // state === 'data'
      if (!cur.dd) {
        const n = Math.min(cur.left, buf.length);
        emit(buf.subarray(0, n)); buf = buf.subarray(n); cur.left -= n;
        if (cur.left === 0) { endEntry(); return true; }
        return false;
      }
      // sin tamaño anunciado: buscar la marca de fin y comprobar que cuadra con lo leído
      let from = 0;
      for (;;) {
        const i = buf.indexOf(0x50, from);
        if (i < 0 || i + 4 > buf.length) { const keep = i < 0 ? 0 : buf.length - i; const n = buf.length - keep; emit(buf.subarray(0, n)); buf = buf.subarray(n); return false; }
        if (buf[i + 1] !== 0x4b || buf[i + 2] !== 0x07 || buf[i + 3] !== 0x08) { from = i + 1; continue; }
        if (i + 28 > buf.length && !finishedInput) { emit(buf.subarray(0, i)); buf = buf.subarray(i); return false; } // falta contexto: esperar
        const pos = cur.consumed + i;
        const ok32 = buf.length >= i + 16 && u32(buf, i + 8) === (pos >>> 0) && (buf.length < i + 20 || isSig(u32(buf, i + 16)));
        const ok64 = buf.length >= i + 24 && u32(buf, i + 8) === (pos >>> 0) && u32(buf, i + 12) === Math.floor(pos / 4294967296) && (buf.length < i + 28 || isSig(u32(buf, i + 24)));
        if (ok32 && (cur.method === 8 || u32(buf, i + 12) === (pos >>> 0))) { emit(buf.subarray(0, i)); buf = buf.subarray(i + 16); endEntry(); return true; }
        if (ok64) { emit(buf.subarray(0, i)); buf = buf.subarray(i + 24); endEntry(); return true; }
        from = i + 1; // era parte de la foto, no una marca
      }
    }

    let finishedInput = false;
    this.push = function (chunk, last) {
      if (chunk && chunk.length) append(chunk);
      if (last) finishedInput = true;
      while (step()) { /* seguir mientras haya avance */ }
      if (last && state !== 'done' && state !== 'header') throw new Error('El zip ha llegado incompleto.');
    };
    this.done = () => finished || state === 'header';
  }

  root.KRTZip = { ZipStream };
})(typeof window !== 'undefined' ? window : globalThis);
