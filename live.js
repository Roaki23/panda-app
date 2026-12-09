/* Live-Bild: MJPEG-Strom (multipart/x-mixed-replace) selbst zerlegen, gemeinsam im Browser und in
   Offline-Tests verwendet. Grund: Ein <img src="/stream"> meldet nicht, ob noch Bilder ankommen –
   bleibt der Strom hängen, steht das Bild still, ohne dass die Seite es merkt. Liest die Seite den
   Strom selbst (fetch), weiß sie bei jedem Bild, dass es ankam, und kann sonst neu verbinden. */
(function (root) {
  const SOI = [0xFF, 0xD8, 0xFF];   // Anfang eines JPEG
  const EOI = [0xFF, 0xD9];         // Ende eines JPEG
  const PUFFER_MAX = 8 * 1024 * 1024;

  function finden(daten, muster, ab) {
    outer: for (let i = Math.max(0, ab); i <= daten.length - muster.length; i++) {
      for (let j = 0; j < muster.length; j++) if (daten[i + j] !== muster[j]) continue outer;
      return i;
    }
    return -1;
  }
  function verbinden(a, b) {
    if (!a.length) return b;
    const c = new Uint8Array(a.length + b.length);
    c.set(a, 0); c.set(b, a.length);
    return c;
  }
  function ascii(daten) {
    let s = '';
    for (let i = 0; i < daten.length; i++) s += String.fromCharCode(daten[i]);
    return s;
  }

  // Liefert eine Funktion, die Stücke des Stroms (Uint8Array) annimmt und für jedes vollständige
  // JPEG aufBild(bytes) aufruft. Bildlänge aus Content-Length (Kameradienst), sonst bis zum JPEG-Ende.
  function zerleger(aufBild) {
    let puffer = new Uint8Array(0);
    return function fuettern(stueck) {
      puffer = verbinden(puffer, stueck);
      for (;;) {
        const anfang = finden(puffer, SOI, 0);
        if (anfang < 0) {
          // nur Kopfzeilen bisher: behalten (Content-Length), aber nicht endlos
          if (puffer.length > 4096) puffer = puffer.slice(puffer.length - 4096);
          return;
        }
        const kopf = ascii(puffer.subarray(Math.max(0, anfang - 400), anfang));
        const treffer = [...kopf.matchAll(/content-length:\s*(\d+)/gi)].pop();
        let ende = -1;
        if (treffer) {
          const n = Number(treffer[1]);
          if (puffer.length < anfang + n) break;
          ende = anfang + n;
        } else {
          const e = finden(puffer, EOI, anfang + 2);
          if (e < 0) break;
          ende = e + 2;
        }
        aufBild(puffer.slice(anfang, ende));
        puffer = puffer.slice(ende);
      }
      if (puffer.length > PUFFER_MAX) puffer = new Uint8Array(0);   // Müll: neu anfangen
    };
  }

  // Wartezeit bis zum nächsten Verbindungsversuch: schnell beim ersten Mal, dann bis 5 s
  function warteZeit(versuch) {
    return Math.min(5000, 500 * Math.pow(2, Math.max(0, versuch)));
  }

  const api = { zerleger, warteZeit };
  if (typeof module !== 'undefined') module.exports = api;
  else root.PandaLive = api;
})(globalThis);
