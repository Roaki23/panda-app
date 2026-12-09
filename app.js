
  const $ = (id) => document.getElementById(id);
  const statusText = $('status-text');
  const statusDot = $('status-dot');
  const objectList = $('object-list');
  const COLORS = { ok: '#3fbf4f', warn: '#e0a526', err: '#e5534b' };
  let busy = false;

  function setStatus(text, level) {
    statusText.textContent = text;
    statusDot.style.background = COLORS[level];
  }
  let selected = null;        // gewähltes Objekt (null = beliebig / Suchlauf)
  let dryRun = true;          // Testmodus laut Laptop
  let lastObjects = [];
  let katalog = [];
  let wissenSignatur = '';
  let erkennungZeit = null;
  let direkteErkennungZeit = null;
  let ablageModus = 'standard';
  let fernBereich = null;
  function setButtons(disabled) {
    $('btn-start').disabled = disabled || programmLaeuft;
    const r = $('btn-erkennen');
    if (r) r.disabled = disabled || programmLaeuft;
    document.querySelectorAll('button.pose').forEach(b => { b.disabled = disabled || programmLaeuft; });
  }

  // ---------- Einstellungen ----------
  function getCfg() {
    try { return JSON.parse(localStorage.getItem('panda-cfg')); } catch (e) { return null; }
  }
  function hasCfg() {
    const c = getCfg();
    return !!(c && c.owner && c.repo && c.token);
  }
  const dlg = $('settings');
  function openSettings() {
    const c = getCfg() || {};
    $('cfg-owner').value = c.owner || '';
    $('cfg-repo').value = c.repo || 'panda-data';
    $('cfg-token').value = c.token || '';
    dlg.showModal();
  }
  $('btn-settings').onclick = openSettings;
  $('cfg-cancel').onclick = () => dlg.close();
  $('cfg-save').onclick = () => {
    localStorage.setItem('panda-cfg', JSON.stringify({
      owner: $('cfg-owner').value.trim(),
      repo: $('cfg-repo').value.trim(),
      token: $('cfg-token').value.trim()
    }));
    dlg.close();
    refresh();
  };

  // ---------- GitHub-API ----------
  function b64decode(b64) {
    const bin = atob(b64.replace(/\n/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
  }
  function b64encode(str) {
    let bin = '';
    new TextEncoder().encode(str).forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin);
  }
  function gh(path, options) {
    const c = getCfg();
    options = options || {};
    return fetch(`https://api.github.com/repos/${c.owner}/${c.repo}/contents/${path}`, {
      method: options.method,
      body: options.body,
      cache: 'no-store',
      headers: Object.assign({
        'Authorization': 'Bearer ' + c.token,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }, options.headers || {})
    });
  }
  async function readJson(path) {
    const r = await gh(path);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('GitHub ' + r.status);
    const d = await r.json();
    return JSON.parse(b64decode(d.content));
  }
  async function sendCommand(action, extra) {
    const id = Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    const body = Object.assign({ action: action, createdAt: new Date().toISOString() }, extra || {});
    const r = await gh(`commands/${id}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'command ' + action, content: b64encode(JSON.stringify(body)) })
    });
    if (!r.ok) throw new Error('GitHub ' + r.status);
    return id;
  }
  async function waitForResult(id) {
    for (let i = 0; i < 30; i++) {            // bis ca. 90 Sekunden
      await new Promise((res) => setTimeout(res, 3000));
      const result = await readJson(`results/${id}.json`);
      if (result && result.state !== 'running') return result;
    }
    return null;
  }

  // ---------- Objekte ----------
  function renderObjects(list) {
    lastObjects = list;
    if (selected && ![...list,...katalog].some((o) => o.name === selected)) selected = null;
    objectList.innerHTML = '';
    if (dryRun) addItem(null, 'Beliebig', 'sicherstes Objekt (Testmodus)');
    else addItem(null, 'Suchlauf', 'Auswahl danach in der Übersicht');
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Noch keine Objekte. „Neu erkennen“ starten.';
      objectList.appendChild(empty);
    }
    const suche = $('objekt-suche').value.toLocaleLowerCase('de');
    const gruppen = new Map();
    list.forEach(o => { if (!gruppen.has(o.name)) gruppen.set(o.name, o); });
    katalog.forEach(o => { if (!gruppen.has(o.name)) gruppen.set(o.name, o); });
    [...gruppen.values()].filter(o => o.name.toLocaleLowerCase('de').includes(suche)).forEach((o) => {
      const info = (o.anzahl > 1 ? o.anzahl + '×' : '') +
        (o.konfidenz > 0 ? ' ' + Math.round(o.konfidenz * 100) + ' %' : '');
      addItem(o.name, o.name, info.trim() || o.beschreibung || 'Im Objektwissen gespeichert', o.vorschau);
    });
    $('auswahl-text').textContent = 'Objekt: ' + (selected || (dryRun ? 'beliebig' : 'Suchlauf'));
    $('modus').textContent = dryRun ? 'Testmodus' : 'Echter Lauf';
    erkennungMalen(list);
  }
  function addItem(value, label, info, vorschau) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'item' + (selected === value ? ' selected' : '');
    item.setAttribute('aria-pressed', String(selected === value));
    const bild = vorschau ? el('img', 'thumb') : el('span', 'thumb', value ? '◇' : '◎');
    if (vorschau) { bild.src = 'data:image/jpeg;base64,' + vorschau; bild.alt = label; bild.loading = 'lazy'; }
    const titel = el('span', '', label.replaceAll('_', ' '));
    item.append(bild, titel);
    if (info) {
      const sm = document.createElement('small');
      sm.textContent = info;
      titel.appendChild(sm);
    }
    if (selected === value) item.append(el('span', 'check', '✓'));
    item.onclick = () => { selected = value; renderObjects(lastObjects); };
    objectList.appendChild(item);
  }

  // ---------- Kamera ----------
  // Normalfall: Die Seite liest den MJPEG-Strom selbst (fetch) und zeichnet jedes Bild in #cam-bild.
  // So weiß sie, wann das letzte Bild kam: Steht der Strom (Tunnel, Programmstart, Kameradienst neu),
  // wird automatisch neu verbunden, und bis dahin bleibt das letzte Bild sichtbar statt einer leeren
  // Fläche. Notweg für alte Browser ohne Stromlesen: wie bisher <img src="/stream">.
  const camImg = $('cam-img');
  const camBild = $('cam-bild');
  const camText = $('cam-text');
  const camLive = $('cam-live');
  const camHinweis = $('cam-hinweis');
  const STROM_MOEGLICH = typeof ReadableStream !== 'undefined' && typeof createImageBitmap === 'function' &&
    typeof Response !== 'undefined' && 'body' in Response.prototype && typeof PandaLive !== 'undefined';
  // Wechselt auf <img>, wenn das Stromlesen in diesem Browser nicht klappt (PandaLive.aufImgWechseln)
  let stromSelbst = STROM_MOEGLICH;
  const BILD_STOCKT_MS = 2000;   // so lange ohne neues Bild: Hinweis „stockt“ (Bild bleibt stehen)
  const BILD_STILL_MS = 5000;    // so lange ohne neues Bild: eingefroren -> neu verbinden
  const ERSTES_BILD_MS = 12000;  // Verbindungsaufbau bis zum ersten Bild (Kameradienst startet evtl. noch)
  let camSrc = '';               // Strom für <img> (multipart)
  let stromSrc = '';             // derselbe Strom zum Selbstlesen (roh=1, ohne multipart)
  let camOk = false;
  let camHatBild = false;        // es wurde schon ein Bild gezeichnet (bleibt beim Neuverbinden stehen)
  const live = { lauf: 0, ctrl: null, timer: null, start: 0, letztes: 0, versuch: 0, dekodiert: false, wartend: null,
    fehlversuche: 0, dekodierFehler: 0, bildGezeigt: false };
  function camShow(ok, text) {
    camOk = ok;
    const bildDa = ok || (stromSelbst && camHatBild);
    if (stromSelbst) camBild.hidden = !bildDa; else camImg.hidden = !ok;
    camLive.hidden = !ok;
    camText.textContent = text || '';
    // Über einem stehengebliebenen Bild steht der Hinweis klein am Rand, sonst groß in der Mitte
    camHinweis.hidden = ok || !bildDa || !text;
    camHinweis.textContent = text || '';
    $('kamera-status').textContent = ok ? 'Liveübertragung aktiv' : bildDa ? 'Letztes Bild – wird neu verbunden' : 'Kein Livebild';
  }
  let camErr = false;
  let lastState = '';
  camImg.onload = () => camShow(true);
  camImg.onerror = () => { camErr = true; camShow(false, 'Kamera nicht erreichbar – neuer Versuch …'); };

  function liveStoppen() {
    live.lauf++;                       // laufende Leseschleife erkennt daran, dass sie veraltet ist
    if (live.ctrl) { live.ctrl.abort(); live.ctrl = null; }
    clearTimeout(live.timer);
    live.timer = null;
  }
  // Nach Abriss oder Stillstand: neuer Versuch mit wachsender Pause (0,5 s … 5 s)
  function liveSpaeter(text) {
    liveStoppen();
    if (!camSrc) return;
    if (PandaLive.aufImgWechseln(live)) { aufImgWechseln(); return; }
    camShow(false, text || (programmLaeuft ? 'Kamera wird vom Programm übernommen …' : 'Kamera nicht erreichbar – neuer Versuch …'));
    const ms = PandaLive.warteZeit(live.versuch++);
    // Mehrfach erfolglos: vielleicht neue Tunneladresse (Agent neu gestartet) – Status gleich neu lesen
    if (live.versuch % 4 === 0) setTimeout(refresh, 0);
    live.timer = setTimeout(liveStarten, ms);
  }
  // Stromlesen klappt hier nicht (z. B. Safari und älterer Agent): Bild wie früher als <img>.
  // Gilt bis zu einer neuen Tunneladresse (dann wird es erneut versucht).
  function aufImgWechseln() {
    liveStoppen();
    stromSelbst = false;
    camBild.hidden = true;
    camErr = false;
    camShow(false, 'Kamera wird verbunden …');
    camImg.src = camSrc + '&t=' + Date.now();
  }
  async function liveStarten() {
    liveStoppen();
    if (!camSrc || document.hidden) return;   // unsichtbar: kein Datenverbrauch, beim Zurückkommen neu
    const lauf = live.lauf;
    const ctrl = new AbortController();
    live.ctrl = ctrl;
    live.start = Date.now();
    live.letztes = 0;
    try {
      const r = await fetch(stromSrc + '&t=' + Date.now(), { cache: 'no-store', signal: ctrl.signal });
      if (!r.ok || !r.body) {
        // 503: Kameradienst gerade weg (Programmstart) – kein Problem dieses Browsers
        if (lauf === live.lauf) liveSpaeter();
        return;
      }
      const leser = r.body.getReader();
      const fuettern = PandaLive.zerleger((jpg) => { if (lauf === live.lauf) bildZeigen(jpg); });
      for (;;) {
        const { done, value } = await leser.read();
        if (done || lauf !== live.lauf) break;
        fuettern(value);
      }
      if (lauf === live.lauf) {          // Strom vom Laptop beendet (z. B. Programmstart)
        if (!live.letztes) live.fehlversuche++;
        liveSpaeter();
      }
    } catch (e) {
      // Abbruch durch den Browser selbst (Safari bei multipart) oder Netz weg
      if (lauf === live.lauf) { live.fehlversuche++; liveSpaeter(); }
    }
  }
  // Nur das neueste Bild zeichnen: kommt eines, während das vorige noch dekodiert wird, ersetzt es
  // das wartende. So hinkt die Anzeige nie hinterher, auch wenn das Gerät langsamer ist als 30 Bilder/s.
  function bildZeigen(jpg) {
    live.letztes = Date.now();
    live.versuch = 0;
    if (live.dekodiert) { live.wartend = jpg; return; }
    live.dekodiert = true;
    createImageBitmap(new Blob([jpg], { type: 'image/jpeg' })).then((bmp) => {
      if (camBild.width !== bmp.width) camBild.width = bmp.width;
      if (camBild.height !== bmp.height) camBild.height = bmp.height;
      camBild.getContext('2d').drawImage(bmp, 0, 0);
      if (bmp.close) bmp.close();
      camHatBild = true;
      live.bildGezeigt = true;
      live.fehlversuche = 0;
      live.dekodierFehler = 0;
      if (!camOk) camShow(true);
    }).catch(() => {
      // einzelnes kaputtes Bild: nächstes abwarten; nie eines dekodierbar: auf <img> wechseln
      live.dekodierFehler++;
      if (stromSelbst && PandaLive.aufImgWechseln(live)) aufImgWechseln();
    }).finally(() => {
      live.dekodiert = false;
      const naechstes = live.wartend;
      live.wartend = null;
      if (naechstes) bildZeigen(naechstes);
    });
  }
  // Wächter: kommen keine neuen Bilder mehr, neu verbinden (ein hängender Strom meldet keinen Fehler)
  setInterval(() => {
    if (!stromSelbst || !camSrc || document.hidden || !live.ctrl) return;
    const jetzt = Date.now();
    if (live.letztes ? jetzt - live.letztes > BILD_STILL_MS : jetzt - live.start > ERSTES_BILD_MS) {
      if (!live.letztes) live.fehlversuche++;   // Verbindung steht, aber nie ein Bild
      liveSpaeter(live.letztes ? 'Bild eingefroren – wird neu verbunden …' : undefined);
    } else if (camOk && live.letztes && jetzt - live.letztes > BILD_STOCKT_MS) {
      camShow(false, 'Bild stockt …');
    }
  }, 1000);

  function setCamera(kamera, online) {
    if (!online || !kamera || !kamera.url) {
      camSrc = '';
      liveStoppen();
      camHatBild = false;
      camImg.removeAttribute('src');
      camShow(false, online ? 'Kamera-Tunnel startet …' : 'Laptop offline – kein Kamerabild');
      return;
    }
    const src = kamera.url + '/stream?key=' + encodeURIComponent(kamera.key);
    if (src !== camSrc) {
      camSrc = src;
      stromSrc = typeof PandaLive !== 'undefined' ? PandaLive.stromAdresse(kamera.url, kamera.key) : src;
      camErr = false;
      live.versuch = 0;
      // neue Adresse (z. B. Agent neu gestartet): Stromlesen wieder versuchen
      live.fehlversuche = 0;
      live.dekodierFehler = 0;
      live.bildGezeigt = false;
      if (STROM_MOEGLICH && !stromSelbst) { stromSelbst = true; camImg.removeAttribute('src'); camImg.hidden = true; }
      camShow(false, 'Kamera wird verbunden …');
      if (stromSelbst) liveStarten(); else camImg.src = src;
    } else if (stromSelbst && !live.ctrl && !live.timer && !document.hidden) {
      liveStarten();   // Sicherheitsnetz: weder Strom noch geplanter Versuch
    }
  }
  // Notweg (<img>): abgerissenen Strom (z. B. beim Programmstart) alle 5 s neu verbinden
  setInterval(() => {
    if (stromSelbst || !camSrc || camOk) return;
    if (!camErr && camImg.naturalWidth > 0) { camShow(true); return; }
    camErr = false;
    camImg.src = camSrc + '&t=' + Date.now();
  }, 5000);
  // sanft = bei Zustandswechseln: einen Strom, der gerade frische Bilder liefert, nicht unterbrechen
  function reconnectCamera(sanft) {
    if (!camSrc) return;
    if (stromSelbst) {
      if (sanft === true && live.ctrl && live.letztes && Date.now() - live.letztes < 1500) return;
      live.versuch = 0;
      camShow(false, 'Kamera wird neu verbunden …');
      liveStarten();
      return;
    }
    camErr = false;
    camShow(false, 'Kamera wird neu verbunden …');
    camImg.src = camSrc + '&t=' + Date.now();
  }
  // Tab/App wieder sichtbar: Live-Bild und Status sofort auffrischen; unsichtbar: Strom anhalten
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (stromSelbst) liveStoppen(); return; }
    reconnectCamera();
    if (hasCfg()) refresh();
  });
  // Live-Bild groß (ganzer Bildschirm); nochmal tippen oder Esc = zurück
  const kameraFeld = document.querySelector ? document.querySelector('.camera') : null;
  function kameraGross(an) {
    if (!kameraFeld) return;
    kameraFeld.classList.toggle('vollbild', an);
    $('kamera-gross').setAttribute('aria-pressed', String(an));
  }
  $('kamera-gross').onclick = () => kameraGross(!kameraFeld.classList.contains('vollbild'));
  if (kameraFeld) kameraFeld.onclick = () => { if (kameraFeld.classList.contains('vollbild')) kameraGross(false); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') kameraGross(false); });

  // ---------- Fragen des Programms (Bestätigung, Übersicht, Ablageplan) ----------
  const fernDlg = $('fern');
  let fernId = null;          // angezeigte Frage
  let fernWahl = [];          // Übersicht: gewählte Nummern in Reihenfolge
  let fernSendet = false;
  let programmLaeuft = false;
  // Damit eine offene Frage offen bleibt, bis sie beantwortet ist oder das Programm sie zurückzieht:
  let fernQuelle = '';               // woher die angezeigte Frage kam: 'direkt' oder 'github'
  const fernErledigt = new Set();    // beantwortete Fragen – eine veraltete Kopie zeigt sie nicht nochmal
  const fernWahlGemerkt = new Map(); // Frage -> schon gewählte Nummern (gehen beim erneuten Anzeigen nicht verloren)
  let fernZeit = 0;                 // Zeitstempel der angezeigten Frage (vom Programm)
  let direktWeg = 0;                 // seit wann die Direktverbindung unterbrochen ist (0 = sie steht)
  const GITHUB_DARF_SCHLIESSEN_MS = 60000;   // erst so lange nach Abriss gilt der (langsame) GitHub-Stand

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function knopf(text, cls, onclick, disabled) {
    const b = el('button', cls, text);
    b.onclick = onclick;
    b.disabled = !!disabled;
    return b;
  }
  function fernBild(frage) {
    if (!frage.bild_url && !frage.bild_b64) return null;
    const img = el('img');
    img.src = frage.bild_url || ('data:image/jpeg;base64,' + frage.bild_b64);
    img.alt = 'Bild vom Roboter';
    img.onclick = () => img.classList.toggle('gross');
    return img;
  }

  // Übersichtsbild mit antippbaren Nummern: zeigt nur den Kartenteil (frage.karte), jede Nummer
  // liegt auf ihrem Objekt (o.pos, 0..1 im ganzen Bild). Tippen aufs Bild = Vollbild, dort kann
  // ebenfalls gewählt werden. Ohne Lagedaten (älteres Programm) -> null, dann bleibt das Bild wie bisher.
  function karteMitNummern(img, frage, umschalten) {
    const k = frage.karte;
    const objekte = (frage.objekte || []).filter((o) => Array.isArray(o.pos));
    if (!Array.isArray(k) || k.length !== 4 || !objekte.length) return null;
    const [x0, y0, x1, y1] = k.map(Number);
    if (!(x1 > x0 && y1 > y0)) return null;
    const feld = el('div', 'karte');
    feld.setAttribute('aria-label', 'Übersichtskarte: Nummer antippen = wählen, Bild antippen = groß');
    img.onclick = null;
    img.style.width = (100 / (x1 - x0)) + '%';
    img.style.left = (-100 * x0 / (x1 - x0)) + '%';
    img.style.top = (-100 * y0 / (y1 - y0)) + '%';
    const seiten = () => {   // Seitenverhältnis des Kartenteils, sobald die Bildgröße bekannt ist
      if (img.naturalWidth) feld.style.setProperty('--seiten', String(((x1 - x0) * img.naturalWidth) / ((y1 - y0) * img.naturalHeight)));
    };
    img.addEventListener('load', seiten); seiten();
    feld.appendChild(img);
    const marken = new Map();
    objekte.forEach((o) => {
      const m = el('button', 'marke' + (o.erreichbar ? '' : ' nein'), String(o.nr));
      m.type = 'button';
      m.title = o.klasse + (o.erreichbar ? '' : ' – nicht greifbar: ' + (o.hinweis || '?'));
      m.style.left = (100 * (o.pos[0] - x0) / (x1 - x0)) + '%';
      m.style.top = (100 * (o.pos[1] - y0) / (y1 - y0)) + '%';
      m.onclick = (e) => { e.stopPropagation(); umschalten(o.nr); };
      feld.appendChild(m);
      marken.set(o.nr, m);
    });
    // Vollbild: dieselbe Karte wandert in eine Ebene über dem Dialog und wieder zurück
    const voll = el('div', 'karte-voll');
    voll.hidden = true;
    const leiste = el('div', 'karte-leiste');
    const gewaehlt = el('span', 'karte-wahl');
    const fertig = knopf('Fertig', 'gruen', (e) => { e.stopPropagation(); zu(); });
    let stufe = 1;   // Zoom im Vollbild (1x..4x), bei vielen Teilen dicht beieinander
    const zoomen = (d) => { stufe = Math.max(1, Math.min(4, stufe + d)); feld.style.setProperty('--stufe', String(stufe)); };
    const kleiner = knopf('−', 'zoom', (e) => { e.stopPropagation(); zoomen(-1); });
    const groesser = knopf('+', 'zoom', (e) => { e.stopPropagation(); zoomen(1); });
    kleiner.setAttribute('aria-label', 'Karte verkleinern'); groesser.setAttribute('aria-label', 'Karte vergrößern');
    leiste.append(kleiner, groesser, gewaehlt, fertig);
    const platz = el('div', 'karte-platz');
    voll.append(platz, leiste);
    const halter = el('div', 'karte-halter');
    halter.append(feld, voll);
    const auf = () => { platz.appendChild(feld); voll.hidden = false; };
    const zu = () => { stufe = 1; feld.style.removeProperty('--stufe'); voll.hidden = true; halter.insertBefore(feld, voll); };
    feld.onclick = () => { if (voll.hidden) auf(); };
    return {
      el: halter,
      malen(wahl) {
        marken.forEach((m, nr) => {
          const i = wahl.indexOf(nr);
          m.classList.toggle('gewaehlt', i >= 0);
          if (i >= 0) m.dataset.reihe = (i + 1) + '.'; else delete m.dataset.reihe;
        });
        gewaehlt.textContent = wahl.length ? 'Reihenfolge: ' + wahl.join(' → ') : 'Nummern antippen zum Wählen';
      },
    };
  }

  function fernZeigen(frage) {
    fernBereich = null;
    const inhalt = $('fern-inhalt');
    const kn = $('fern-knoepfe');
    inhalt.innerHTML = '';
    kn.innerHTML = '';
    $('fern-status').textContent = '';
    if (frage.art === 'bestaetigung') {
      $('fern-titel').textContent = 'Bestätigung nötig';
      inhalt.appendChild(el('div', 'warnung', frage.text || ''));
      inhalt.appendChild(el('p', 'fern-text',
        'Nur bestätigen, wenn du selbst am Roboter stehst und den Not-Halt in der Hand hast.'));
      kn.append(
        knopf('Abbruch', 'rot', () => fernAntwort('abbruch')),
        knopf('Ja, ich stehe mit Not-Halt am Roboter', 'gruen', () => fernAntwort('ja')));
    } else if (frage.art === 'auswahl') {
      $('fern-titel').textContent = 'Übersicht: Objekte wählen';
      inhalt.appendChild(el('p', 'fern-text',
        'Nummern im Bild oder in der Liste in der Reihenfolge antippen, in der gegriffen werden soll. Nochmal tippen = wieder weg. Bild antippen = groß, dort geht das Wählen genauso.'));
      if (frage.hinweis) inhalt.appendChild(el('div', 'warnung', frage.hinweis));
      const img = fernBild(frage);
      let karte = null;
      if (img && ablageModus === 'individuell' && frage.ablage_waehlbar) {
        bereichEditor(img, inhalt);
      } else if (img) {
        karte = karteMitNummern(img, frage, (nr) => umschalten(nr));
        inhalt.appendChild(karte ? karte.el : img);
      }
      if (ablageModus === 'individuell' && !frage.ablage_waehlbar) {
        inhalt.append(el('div', 'warnung', 'Keine gemessene Ablagefläche vorhanden. Individuelle Ablage nicht verfügbar; bitte abbrechen und die Ablage prüfen.'));
      }
      const erkannte = (frage.objekte || []).map(o => ({name:o.klasse, konfidenz:o.yolo_konf, quelle:o.quelle === 'gpt' ? 'gpt' : 'yolo', vorschau:o.vorschau, gpt_ausstehend:!!o.gpt && o.quelle !== 'gpt'}));
      erkennungZeit = new Date().toISOString();
      renderObjects(erkannte);
      const liste = el('div', 'liste');
      inhalt.appendChild(liste);
      fernWahl = (fernWahlGemerkt.get(String(frage.id)) || frage.vorwahl || []).slice();
      const los = knopf('Los', 'gruen', () => fernAntwort('ok', fernWahl), !fernWahl.length);
      const umschalten = (nr) => {
        const j = fernWahl.indexOf(nr);
        if (j >= 0) fernWahl.splice(j, 1); else fernWahl.push(nr);
        fernWahlGemerkt.set(String(frage.id), fernWahl.slice());
        los.disabled = !fernWahl.length || fernSendet;
        malen();
      };
      const malen = () => {
        if (karte) karte.malen(fernWahl);
        liste.innerHTML = '';
        (frage.objekte || []).forEach((o) => {
          const b = el('button', 'obj' + (fernWahl.includes(o.nr) ? ' gewaehlt' : '') + (o.erreichbar ? '' : ' nein'));
          const nr = el('span', 'nr', String(o.nr));
          const t = el('span', '', o.klasse);
          const info = [];
          if (o.hoehe_cm) info.push(o.hoehe_cm + ' cm hoch');
          if (o.abstand_cm) info.push(o.abstand_cm + ' cm entfernt');
          if (o.yolo_konf) info.push('YOLO ' + Math.round(o.yolo_konf * 100) + ' %');
          if (!o.erreichbar) info.push('nicht greifbar: ' + (o.hinweis || '?'));
          t.appendChild(el('small', '', info.join(' · ')));
          b.append(nr);
          if (o.vorschau) { const bild = el('img', 'thumb'); bild.src = 'data:image/jpeg;base64,' + o.vorschau; bild.alt = o.klasse; b.append(bild); }
          b.append(t);
          const i = fernWahl.indexOf(o.nr);
          if (i >= 0) b.appendChild(el('span', 'reihe', (i + 1) + '.'));
          b.onclick = () => umschalten(o.nr);
          liste.appendChild(b);
        });
      };
      malen();
      kn.append(knopf('Abbruch', 'rot', () => fernAntwort('abbruch')), los);
    } else if (frage.art === 'plan') {
      $('fern-titel').textContent = 'Ablageplan prüfen';
      const teile = frage.teile || [];
      const fehlt = frage.fehlt || [];
      inhalt.appendChild(el('p', 'fern-text',
        teile.length + ' von ' + (teile.length + fehlt.length) + ' Objekt(en) passen auf die Ablage. Grüne Zahl = Reihenfolge beim Ablegen.'));
      if (fehlt.length) {
        inhalt.appendChild(el('div', 'warnung',
          'Passt nicht: ' + fehlt.map((f) => f.nr + ': ' + f.klasse + ' (' + f.grund + ')').join('; ')));
      }
      const img = fernBild(frage);
      if (img) inhalt.appendChild(img);
      kn.append(
        knopf('Abbruch', 'rot', () => fernAntwort('abbruch')),
        knopf('Auswahl ändern', '', () => fernAntwort('aendern')),
        knopf(fehlt.length ? 'Nur mit den passenden starten' : 'Starten', 'gruen',
          () => fernAntwort('starten'), !teile.length));
    } else {
      $('fern-titel').textContent = 'Unbekannte Frage';
    }
    if (!fernDlg.open) fernDlg.showModal();
  }

  async function fernAntwort(antwort, auswahl) {
    if (fernSendet || !fernId) return;
    fernSendet = true;
    const id = fernId;
    $('fern-knoepfe').querySelectorAll('button').forEach((b) => (b.disabled = true));
    $('fern-status').textContent = direktOk ? 'Antwort wird gesendet …' : 'Antwort wird gesendet … (über GitHub, bis zu 15 s)';
    try {
      if (antwort === 'ok' && ablageModus === 'individuell' && !fernBereich) throw new Error('Zuerst einen gültigen Ablagebereich im Bild ziehen.');
      const result = await befehl('antwort', { id: id, antwort: antwort, auswahl: auswahl || [], bereich: antwort === 'ok' ? fernBereich : null });
      if (result && result.state === 'done') {
        fernErledigt.add(id);
        fernWahlGemerkt.delete(id);
        if (fernId === id) { fernDlg.close(); }
        setStatus('Antwort übergeben', 'ok');
      } else if (result && /nicht mehr offen/.test(result.message || '')) {
        // Das Programm wartet nicht mehr auf diese Frage (beantwortet, abgelaufen, beendet): schließen
        fernErledigt.add(id);
        if (fernId === id) { fernDlg.close(); }
        setStatus('Frage war nicht mehr offen', 'warn');
      } else {
        $('fern-status').textContent = 'Fehler: ' + ((result && result.message) || 'keine Antwort vom Laptop');
        $('fern-knoepfe').querySelectorAll('button').forEach((b) => (b.disabled = false));
      }
    } catch (e) {
      $('fern-status').textContent = 'Fehler: ' + e.message;
      $('fern-knoepfe').querySelectorAll('button').forEach((b) => (b.disabled = false));
    } finally {
      fernSendet = false;
    }
  }

  // quelle: 'direkt' (Laptop über den Tunnel, gilt sofort) oder 'github' (Notweg, hinkt hinterher).
  // Eine Frage aus der Direktverbindung schließt nur die Direktverbindung (das Programm hat sie
  // zurückgezogen) oder die Antwort. Der GitHub-Stand ist bei kurzen Aussetzern der Direktverbindung
  // oft noch alt (Commit dauert einige Sekunden) und hätte die Auswahl sonst geschlossen oder durch
  // eine schon beantwortete Frage ersetzt. Erst wenn die Direktverbindung länger weg ist, zählt GitHub.
  function frageAnwenden(frage, quelle) {
    const id = frage && frage.id ? String(frage.id) : null;
    if (id === fernId) { if (id && quelle === 'direkt') fernQuelle = 'direkt'; return; }
    if (fernSendet || (id && fernErledigt.has(id))) return;
    // Nur eine noch offene, direkt erhaltene Frage ist geschützt; eine neuere Frage (Zeit des
    // Programms) darf GitHub trotzdem zeigen.
    const neuer = id && Number(frage.zeit) > fernZeit;
    if (quelle === 'github' && fernId && fernQuelle === 'direkt' && fernDlg.open && !fernErledigt.has(fernId) &&
        !neuer && (!direktWeg || Date.now() - direktWeg < GITHUB_DARF_SCHLIESSEN_MS)) return;
    fernId = id;
    fernQuelle = quelle || '';
    fernZeit = id ? Number(frage.zeit) || 0 : 0;
    if (id) {
      fernZeigen(frage);
      if (navigator.vibrate) navigator.vibrate(200);
    } else if (fernDlg.open) {
      fernDlg.close();
    }
  }
  async function fernPruefen() {
    if (!hasCfg() || fernSendet || direktOk) return;   // direkt verbunden: kommt über /zustand
    try {
      frageAnwenden(await readJson('anfrage.json'), 'github');
    } catch (e) { /* nächster Versuch */ }
  }
  // Über GitHub (Notweg): während das Programm läuft alle 3 s nach Fragen sehen
  setInterval(() => { if (programmLaeuft || fernId) fernPruefen(); }, 3000);

  // ---------- Direkte Verbindung zum Laptop (Tunnel) ----------
  let direkt = null;          // {url, key} aus status.json
  let direktOk = false;       // letzte direkte Anfrage hat geklappt
  async function direktFetch(pfad, optionen, ms) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      const r = await fetch(direkt.url + pfad + (pfad.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(direkt.key),
        Object.assign({ cache: 'no-store', signal: ctrl.signal }, optionen || {}));
      if (!r.ok) throw new Error('Laptop ' + r.status);
      return r;
    } finally {
      clearTimeout(t);
    }
  }
  // Befehl senden: direkt über den Tunnel, sonst über GitHub
  async function befehl(action, extra) {
    if (direkt && direktOk) {
      try {
        // text/plain: einfache Anfrage ohne Vorab-Prüfung (schneller)
        const r = await direktFetch('/befehl', {
          method: 'POST', headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify(Object.assign({ action: action }, extra || {})),
        }, 70000);
        direktOk = true;
        direktWeg = 0;
        return await r.json();
      } catch (e) {
        direktOk = false;
        if (!direktWeg) direktWeg = Date.now();
        // Empfang unklar: keine automatische Wiederholung eines Bewegungsbefehls.
        throw new Error('Antwort unterbrochen. Status am Laptop prüfen; Befehl wurde nicht erneut gesendet.');
      }
    }
    setStatus('Befehl über GitHub …', 'warn');
    const id = await sendCommand(action, extra);
    return await waitForResult(id);
  }
  function zeigeLauf(ll, laeuft) {
    const lauf = $('lauf');
    if (ll && ll.meldung && !laeuft) {
      lauf.hidden = false;
      lauf.className = 'lauf' + (ll.fehler ? ' fehler' : '');
      lauf.textContent = 'Letzter Lauf' + (ll.zeit ? ' (' + ll.zeit.slice(11, 16) + ' Uhr)' : '') + ': ' + ll.meldung;
    } else {
      lauf.hidden = true;
    }
  }
  let zustandLaeuft = false;
  let zustandStand = '';      // Stand der letzten Antwort: der Laptop antwortet erst bei Änderung
  let zustandWarten = 1000;   // Pause bis zur nächsten Abfrage (0 = sofort weiter warten)
  async function zustandDirekt() {
    if (!direkt || zustandLaeuft) return;
    zustandLaeuft = true;
    zustandWarten = 1000;
    try {
      const pfad = zustandStand ? '/zustand?warte=20&stand=' + encodeURIComponent(zustandStand) : '/zustand';
      const z = await (await direktFetch(pfad, null, zustandStand ? 30000 : 4000)).json();
      // Älterer Agent ohne Stand: wie bisher jede Sekunde
      if (z.stand) { zustandStand = z.stand; zustandWarten = 0; } else zustandStand = '';
      direktOk = true;
      direktWeg = 0;
      dryRun = z.dryRun !== false;
      if (!busy) setStatus(z.state + (z.dryRun ? ' (Testmodus)' : ''), 'ok');
      const vorher = programmLaeuft;
      programmLaeuft = !!z.programmLaeuft;
      setButtons(busy);
      $('verbindung').textContent = 'Direkt verbunden';
      if (z.objectsZeit && (!erkennungZeit || z.objectsZeit > erkennungZeit)) {
        const obj = await (await direktFetch('/objekte', null, 4000)).json();
        erkennungZeit = obj.zeit;
        direkteErkennungZeit = obj.zeit;
        renderObjects(obj.objects || []);
      }
      if (vorher !== programmLaeuft) reconnectCamera(true);
      zeigeLauf(z.letzterLauf, programmLaeuft);
      if (z.frage && z.frage.bild) {
        z.frage.bild_url = direkt.url + '/frage.jpg?id=' + encodeURIComponent(z.frage.id) + '&key=' + encodeURIComponent(direkt.key);
      }
      frageAnwenden(z.frage, 'direkt');
    } catch (e) {
      direktOk = false;
      if (!direktWeg) direktWeg = Date.now();
      zustandStand = '';
      zustandWarten = 2000;
      $('verbindung').textContent = 'Direktverbindung unterbrochen';
    } finally {
      zustandLaeuft = false;
    }
  }
  // Schleife statt festem Takt: mit Stand wartet der Laptop selbst, bis sich etwas ändert
  (function zustandSchleife() {
    const weiter = () => setTimeout(zustandSchleife, direkt ? zustandWarten : 1000);
    if (!direkt || document.hidden) { setTimeout(zustandSchleife, 1000); return; }
    zustandDirekt().then(weiter, weiter);
  })();
  fernDlg.addEventListener('cancel', (e) => e.preventDefault());   // Esc schließt nicht aus Versehen

  // ---------- Ablauf ----------
  async function refresh() {
    if (!hasCfg()) {
      setStatus('Bitte Einstellungen öffnen', 'warn');
      renderObjects([]);
      setCamera(null, false);
      camText.textContent = 'Kamera: erst Einstellungen öffnen (⚙)';
      return;
    }
    if (refreshLaeuft) return;
    refreshLaeuft = true;
    try {
      const [status, obj] = await Promise.all([readJson('status.json'), readJson('objects.json')]);
      let online = false;
      if (!status) {
        setStatus('Laptop noch nie verbunden', 'warn');
      } else {
        const age = Date.now() - new Date(status.lastSeen).getTime();
        online = age < 180000;
        if (!direktOk) {
          dryRun = status.dryRun !== false;
          if (online) setStatus((status.state || 'Bereit') + (status.dryRun ? ' (Testmodus)' : ''), 'ok');
          else setStatus('Laptop offline', 'err');
        }
      }
      direkt = online && status.kamera && status.kamera.url ? status.kamera : null;
      if (!direkt) { direktOk = false; if (!direktWeg) direktWeg = Date.now(); }
      setCamera(status && status.kamera, online);
      if (!direktOk) {
        // Notweg über GitHub: Status, letzter Lauf und Fragen von dort
        const state = status ? String(status.state) : '';
        zeigeLauf(status && status.letzterLauf, /läuft/i.test(state));
        programmLaeuft = online && /läuft/i.test(state);
        fernPruefen();
        if (lastState && state !== lastState) reconnectCamera(true);
        lastState = state;
        zustandDirekt();   // gleich die direkte Verbindung versuchen
      }
      const list = obj && Array.isArray(obj.objects)
        ? obj.objects.map((o) => (typeof o === 'string' ? { name: o } : o))
        : [];
      if (!direktOk && (!erkennungZeit || (obj && obj.zeit >= erkennungZeit))) {
        erkennungZeit = obj && obj.zeit;
        direkteErkennungZeit = erkennungZeit;
        renderObjects(list);
      }
      $('verbindung').textContent = direktOk ? 'Direkt verbunden' : online ? 'GitHub-Verbindung · verzögert' : 'Offline';
    } catch (e) {
      setStatus('Fehler: ' + e.message, 'err');
    } finally {
      refreshLaeuft = false;
    }
  }

  async function runAction(action, extra, doneText) {
    if (!hasCfg()) { openSettings(); return; }
    if (busy) return;
    busy = true;
    setButtons(true);
    try {
      setStatus('Befehl wird gesendet …', 'warn');
      const result = await befehl(action, extra);
      if (result && result.objects) { erkennungZeit = result.zeit; direkteErkennungZeit = result.zeit; renderObjects(result.objects); }
      if ((action === 'start' || action === 'pose') && result?.state === 'done') programmLaeuft = true;
      if (!result) setStatus('Keine Antwort vom Laptop', 'err');
      else if (result.state === 'done') setStatus(result.message || doneText, 'ok');
      else setStatus(result.message || 'Fehler', 'err');
    } catch (e) {
      setStatus('Fehler: ' + e.message, 'err');
    } finally {
      busy = false;
      setButtons(false);
      setTimeout(refresh, direktOk ? 1500 : 4000);
    }
  }

  $('btn-start').onclick = () => {
    if (ablageModus === 'individuell' && (selected || dryRun)) {
      setStatus('Individuelle Ablage benötigt einen echten Suchlauf. Bitte „Suchlauf“ wählen.', 'warn');
      return;
    }
    runAction('start', { objekt: selected }, 'Programm gestartet');
  };
  $('btn-erkennen').onclick = () => runAction('erkennen', null, 'Objekte erkannt');
  // Greifer öffnen / Home / Parken: das Skript fragt vor dem Fahren hier in der App nach
  document.querySelectorAll('button.pose').forEach(b => {
    b.onclick = () => runAction('pose', { ziel: b.dataset.ziel }, b.textContent + ' gestartet');
  });
  // Stopp: sofort, ohne Rückfrage und unabhängig von anderen laufenden Befehlen (kein Not-Halt)
  $('btn-stopp').onclick = async () => {
    if (!hasCfg()) return openSettings();
    const b = $('btn-stopp');
    b.disabled = true;
    setStatus('Stopp wird gesendet …', 'warn');
    try {
      const r = await befehl('stopp');
      setStatus((r && r.message) || 'Stopp gesendet', r && r.state === 'done' ? 'warn' : 'err');
    } catch (e) {
      setStatus('Stopp nicht angekommen – am Laborrechner Strg+C oder Not-Halt! (' + e.message + ')', 'err');
    } finally {
      b.disabled = false;
      setTimeout(refresh, 1500);
    }
  };
  $('objekt-suche').oninput = () => renderObjects(lastObjects);
  $('kamera-neu').onclick = reconnectCamera;
  document.querySelectorAll('input[name="ablage"]').forEach(r => r.onchange = () => {
    ablageModus = r.value;
    $('ablage-hilfe').textContent = r.value === 'standard' ? 'Die bestehende Ablagefläche verwenden.' : 'Nach dem Suchlauf im Übersichtsbild ziehen. Der Bereich muss innerhalb der gemessenen Ablage liegen.';
  });
  $('objekt-neu').onclick = () => { if (!hasCfg()) return openSettings(); $('neues-objekt').showModal(); };
  $('neu-abbrechen').onclick = () => $('neues-objekt').close();
  $('objekt-form').onsubmit = async e => {
    e.preventDefault();
    $('neu-speichern').disabled = true;
    $('neu-status').textContent = 'Wird gespeichert …';
    try {
      const r = await befehl('objekt_anlegen', {name:$('neu-name').value.trim(), beschreibung:$('neu-beschreibung').value.trim()});
      $('neu-status').textContent = r?.message || 'Keine Antwort vom Laptop';
      if (r?.state === 'done') {
        katalog.push({name:$('neu-name').value.trim(), beschreibung:$('neu-beschreibung').value.trim()});
        renderObjects(lastObjects); $('objekt-form').reset();
      }
    } catch (err) { $('neu-status').textContent = err.message; }
    finally { $('neu-speichern').disabled = false; }
  };
  document.querySelectorAll('nav a').forEach(a => a.onclick = () => {
    document.querySelectorAll('nav a').forEach(n => n.classList.toggle('active', n === a));
  });

  // ---------- Tests am Roboter (zum Abhaken) ----------
  // Knöpfe: [Aufgaben-ID beim Agent, Text, Art]  roboter = Roboter fährt, terminal = läuft am Laborrechner
  const TESTS = [
    { titel: '0. Vorbereitung', knoepfe: [['gpt', 'GPT prüfen']], punkte: [
      ['gpt', '„GPT prüfen“ zeigt: Schlüssel gefunden, Server erreichbar, Schlüssel gültig.'],
    ] },
    { titel: '1. Lauf mit Bericht', hinweis: '4–6 gemischte Teile auf den Tisch legen.',
      knoepfe: [['lauf', 'Lauf mit Suchlauf', 'roboter'], ['bericht', 'Bericht öffnen'],
                ['verlauf', 'Verlauf aller Läufe']],
      punkte: [
        ['arm', 'Der Arm verhält sich wie bisher und wartet nicht länger auf GPT.'],
        ['ende', 'Am Ende „Bericht zum Lauf … entsteht“, das Programm endet normal.'],
        ['bericht', '„Bericht öffnen“ zeigt den Lauf (am Laborrechner öffnet er sich nach höchstens etwa 90 s von selbst).'],
        ['anzahl', 'Anzahl und Nummern der Teile stimmen mit der Übersicht.'],
        ['karte', 'Lage auf der Tischkarte passt (oben = vom Roboter weg).'],
        ['fotos', 'Die Fotoausschnitte zeigen das richtige Teil.'],
        ['griff', '„gewählt“ und „gegriffen“ stimmen.'],
        ['namen', 'Die GPT-Namen sind sinnvoll.'],
        ['zwei', 'Nach einem zweiten Lauf: „Verlauf aller Läufe“ zeigt zwei Zeilen, das Diagramm im Bericht zwei Balken.'],
      ],
      erwartet: 'Erwartet, kein Fehler: Mit yolo11x.pt liegt der YOLO-Anteil bei 0 %, alle Teile laufen über GPT.' },
    { titel: '2. Sonderfälle', knoepfe: [['auswertung', 'Auswertung (Text)']], punkte: [
      ['stopp', 'Lauf mit dem Stopp-Taster abbrechen: Programm endet sauber, Bericht kommt trotzdem.'],
      ['netz', 'Lauf ohne Netz: bricht nicht ab, Bericht zeigt „GPT-Fehler“ oder „noch unklar“.'],
      ['text', '„Auswertung (Text)“ zeigt dieselben Teile wie der Bericht.'],
    ] },
    { titel: '3. Anlernen', knoepfe: [['anlernen', 'Anlernen', 'roboter terminal'], ['datenbank', 'Datenbank-Info']],
      punkte: [
        ['umrunden', 'Der Roboter umrundet das Teil wie bisher.'],
        ['vorschlag', 'Erst wenn der Roboter steht, kommt der GPT-Vorschlag (Name, Material, Masse, Maße).'],
        ['enter', 'Im Terminal am Laborrechner mit Enter übernommen.'],
        ['klasse', '„Datenbank-Info“ zeigt die neue Klasse.'],
        ['aehnlich', 'Zweites, ähnliches Teil: Die vorhandene Klasse erscheint als nummerierter Vorschlag.'],
      ] },
    { titel: '4. Lernkette (später, ohne Roboter)',
      knoepfe: [['namen', 'Neue GPT-Namen prüfen', 'terminal'], ['export', 'Datensatz exportieren', 'terminal'],
                ['probelauf', 'YOLO-Probelauf', 'terminal'], ['labels', 'Labels prüfen', 'terminal'],
                ['tests', 'Tests (offline)', 'terminal']],
      punkte: [
        ['namen', '„Neue GPT-Namen prüfen“ zeigt neue Namen und ähnliche Klassen.'],
        ['export', '„Datensatz exportieren“ meldet übermalte Fotos.'],
        ['uebermalt', 'In images/train: ungeklärte Teile grau übermalt, beschriftete unversehrt.'],
        ['probelauf', 'Optional: „YOLO-Probelauf“ läuft durch.'],
      ] },
  ];
  const ROBOTER_TEXT = 'Der Roboter fährt. Nur starten, wenn du selbst am Roboter stehst und den Not-Halt in der Hand hast.';
  let testHaken = {};
  try { testHaken = JSON.parse(localStorage.getItem('panda-tests')) || {}; } catch (e) { testHaken = {}; }
  let testBusy = false;

  function testKnopf(id, text, art) {
    const roboter = art.includes('roboter');
    const b = knopf(roboter ? '⚠ ' + text : text, roboter ? 'roboter' : 'secondary',
      () => testStarten(id, text, art), testBusy);
    if (art.includes('terminal')) b.append(el('span', 'art', '▸ Terminal'));
    return b;
  }
  function testsMalen() {
    const ziel = $('test-gruppen');
    ziel.replaceChildren();
    let alle = 0, fertig = 0;
    TESTS.forEach((g, gi) => {
      const box = el('div', 'gruppe');
      const h = el('h3');
      const n = g.punkte.filter((p) => testHaken[gi + '.' + p[0]]).length;
      alle += g.punkte.length; fertig += n;
      h.append(el('span', '', g.titel), el('span', 'zahl', n + ' / ' + g.punkte.length + ' erledigt'));
      box.append(h);
      if (g.hinweis) box.append(el('p', 'muted', g.hinweis));
      const st = el('div', 'starter');
      g.knoepfe.forEach(([id, text, art]) => st.append(testKnopf(id, text, art || '')));
      box.append(st);
      g.punkte.forEach(([pid, text]) => {
        const key = gi + '.' + pid;
        const lab = el('label', 'punkt' + (testHaken[key] ? ' erledigt' : ''));
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = !!testHaken[key];
        cb.onchange = () => {
          if (cb.checked) testHaken[key] = new Date().toISOString(); else delete testHaken[key];
          localStorage.setItem('panda-tests', JSON.stringify(testHaken));
          testsMalen();
        };
        lab.append(cb, el('span', '', text));
        box.append(lab);
      });
      if (g.erwartet) box.append(el('p', 'erwartet', g.erwartet));
      ziel.append(box);
    });
    $('test-stand').textContent = fertig + ' von ' + alle + ' Punkten abgehakt';
  }
  $('test-reset').onclick = () => {
    if (!confirm('Alle Häkchen zurücksetzen?')) return;
    testHaken = {};
    localStorage.setItem('panda-tests', '{}');
    testsMalen();
  };

  function testMeldung(text, fehler) {
    const m = $('test-meldung');
    m.textContent = text;
    m.className = fehler ? 'fehler' : fehler === false ? 'ok' : '';
  }
  async function testStarten(id, text, art) {
    if (!hasCfg()) { openSettings(); return; }
    if (testBusy) return;
    if (art.includes('roboter') && !confirm(ROBOTER_TEXT)) return;
    if (id === 'bericht') {
      // Bericht mit Fotos nur über die direkte Verbindung (nie über GitHub)
      if (!direkt || !direktOk) { testMeldung('Bericht nur über die direkte Verbindung zum Laborrechner – gerade nicht erreichbar.', true); return; }
      window.open(direkt.url + '/bericht?key=' + encodeURIComponent(direkt.key) + '&t=' + Date.now(), '_blank');
      testMeldung('Bericht wird erzeugt und in neuem Tab geöffnet …');
      return;
    }
    testBusy = true;
    testsMalen();
    testMeldung(text + ': wird gestartet …' + (direkt && direktOk ? '' : ' (über GitHub, bis zu 90 s)'));
    try {
      const r = await befehl('aufgabe', { aufgabe: id });
      if (!r) testMeldung(text + ': keine Antwort vom Laptop', true);
      else testMeldung(r.message || r.state, r.state !== 'done');
      if (r && r.state === 'done' && id === 'lauf') programmLaeuft = true;
      const aus = $('test-ausgabe');
      if (r && r.ausgabe) { aus.textContent = r.ausgabe; aus.hidden = false; }
      else if (r && r.state === 'done') aus.hidden = true;
    } catch (e) {
      testMeldung(text + ': Fehler – ' + e.message, true);
    } finally {
      testBusy = false;
      testsMalen();
      setTimeout(refresh, direktOk ? 1500 : 4000);
    }
  }
  testsMalen();

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');

  let refreshLaeuft = false;
  renderObjects([]);
  refresh();
  setInterval(refresh, 15000);

  function erkennungMalen(list) {
    const ziel = $('erkennung-liste'); ziel.replaceChildren();
    $('erkennung-zeit').textContent = erkennungZeit ? 'Stand ' + datum(erkennungZeit) : 'Noch keine Erkennung';
    if (!list.length) { ziel.append(el('p', 'empty', 'Noch keine Erkennung vorhanden.')); return; }
    list.forEach(o => {
      const gpt = o.quelle === 'gpt';
      const konf = typeof o.konfidenz === 'number' && Number.isFinite(o.konfidenz) ? Math.max(0, Math.min(1, o.konfidenz)) : null;
      const row = el('div', 'detection-row');
      const name = el('span', '', o.name.replaceAll('_', ' '));
      if (o.gpt_ausstehend) name.append(el('small', '', ' · ChatGPT angefragt'));
      if (o.gpt_fehler) name.append(el('small', '', ' · ChatGPT-Fehler'));
      if (gpt) name.append(el('small', '', ' · GPT-Selbsteinschätzung: '+(typeof o.gpt_sicherheit==='number'?Math.round(o.gpt_sicherheit*100)+'%':'nicht angegeben')));
      const bar = el('div', 'bar'); const fill = el('span');
      fill.style.width = (konf === null ? 0 : konf*100) + '%';
      fill.style.background = gpt ? 'var(--purple)' : 'var(--blue)'; bar.append(fill);
      // YOLO-Konfidenz bleibt YOLO-Konfidenz, auch wenn GPT den Namen liefert.
      bar.title = gpt ? 'YOLO-Konfidenz vor der Namensprüfung; keine GPT-Wahrscheinlichkeit' : 'YOLO-Konfidenz';
      row.append(name, el('span', 'badge source-' + (gpt ? 'gpt' : 'yolo'), gpt ? 'ChatGPT' : 'YOLO'), bar,
        el('span', '', konf === null ? '—' : Math.round(konf*100) + '%'));
      ziel.append(row);
    });
    ziel.append(el('p','micro','Balken: YOLO-Konfidenz. GPT-Selbsteinschätzungen sind keine kalibrierten Wahrscheinlichkeiten.'));
  }

  function datum(wert) {
    const d = new Date(wert);
    return Number.isNaN(d.getTime()) ? 'Unbekannt' : d.toLocaleString('de-DE', {day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'});
  }

  function bereichEditor(img, inhalt) {
    const feld = el('div', 'bereich-bild'); const rahmen = el('div', 'bereich-rahmen'); rahmen.hidden = true;
    const hinweis = el('p', 'bereich-status', 'Innerhalb der eingezeichneten Ablage ziehen. Mit Maus, Finger oder Stift.');
    feld.tabIndex = 0; feld.setAttribute('aria-label', 'Ablagebereich im Übersichtsbild ziehen');
    img.onclick = null; feld.append(img, rahmen); inhalt.append(feld, hinweis);
    let start = null;
    const punkt = e => { const r = feld.getBoundingClientRect(); return [Math.max(0, Math.min(1,(e.clientX-r.left)/r.width)),Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))]; };
    const malen = r => { rahmen.hidden = false; Object.assign(rahmen.style,{left:r[0]*100+'%',top:r[1]*100+'%',width:(r[2]-r[0])*100+'%',height:(r[3]-r[1])*100+'%'}); };
    feld.onpointerdown = e => { if (!img.complete || !img.naturalWidth) return; start = punkt(e); fernBereich = null; feld.setPointerCapture(e.pointerId); malen([...start,...start]); };
    feld.onpointermove = e => { if (start) malen(PandaStatistik.rechteck(start,punkt(e))); };
    feld.onpointerup = e => {
      if (!start) return;
      const r = PandaStatistik.rechteck(start,punkt(e)); start = null;
      if (r[2]-r[0] < .01 || r[3]-r[1] < .01) { fernBereich=null; rahmen.hidden=true; hinweis.textContent='Bereich zu klein. Bitte erneut ziehen.'; return; }
      fernBereich=r; malen(r); hinweis.textContent='Bereich markiert. Er wird beim Übernehmen auf die gemessene Ablage geprüft.';
    };
    feld.onpointercancel = () => { start=null; fernBereich=null; rahmen.hidden=true; };
    // Alternative zur Ziehbewegung: vier Prozentwerte, auch per Tastatur bedienbar.
    const details = el('details'); details.append(el('summary', '', 'Bereich über Koordinaten eingeben'));
    const inputs = ['Links','Oben','Rechts','Unten'].map((name,i) => {
      const label=el('label','',name+' (%)'); const input=el('input'); input.type='number'; input.min='0'; input.max='100'; input.step='.1'; input.value=String([25,25,75,75][i]); label.append(input); details.append(label); return input;
    });
    details.append(knopf('Bereich übernehmen','secondary',() => {
      const r=inputs.map(i=>Number(i.value)/100);
      if (r.some(n=>!Number.isFinite(n)||n<0||n>1)||r[2]-r[0]<.01||r[3]-r[1]<.01) { hinweis.textContent='Bitte gültige Grenzen zwischen 0 und 100 eingeben.'; return; }
      fernBereich=r; malen(r); hinweis.textContent='Bereich markiert; die gemessene Ablage wird beim Übernehmen geprüft.';
    })); inhalt.append(details);
  }

  let statistikDaten = null, statistikBusy = false;
  async function statistikLaden() {
    if (statistikBusy || !hasCfg()) return;
    if (!direktOk) { $('statistik-hinweis').textContent='Für aktuelle Laufstatistiken wird die Direktverbindung zum Laborrechner benötigt.'; return; }
    statistikBusy = true; $('statistik-neu').disabled=true;
    try {
      statistikDaten = await (await direktFetch('/statistik', null, 8000)).json();
      statistikMalen(); $('export').disabled=false;
      $('datenstand').textContent='Datenstand '+datum(statistikDaten.zeit);
      try {
        const w = await (await direktFetch('/erkennung', null, 8000)).json();
        katalog = w.katalog || [];
        const signatur=JSON.stringify(w.objekte);
        const neueste = Math.max(...(w.objekte||[]).map(o=>Date.parse(o.zeit)).filter(Number.isFinite));
        if (w.objekte?.length && signatur !== wissenSignatur && (!direkteErkennungZeit || neueste >= Date.parse(direkteErkennungZeit))) {
          wissenSignatur=signatur; erkennungZeit=new Date(neueste).toISOString();
          const mitBildern=w.objekte.map(o=>({...o,vorschau:lastObjects.find(a=>a.name===o.name)?.vorschau}));
          renderObjects(mitBildern);
        } else renderObjects(lastObjects);
      } catch { /* Laufstatistik bleibt unabhängig vom Objektwissen verfügbar. */ }
    } catch (e) { $('statistik-hinweis').textContent='Statistik nicht erreichbar. Panda Agent aktualisieren bzw. Verbindung prüfen. Vorhandene Anzeige ist möglicherweise veraltet.'; }
    finally { statistikBusy=false; $('statistik-neu').disabled=false; }
  }
  function statistikMalen() {
    if (!statistikDaten) return;
    const s=PandaStatistik.berechnen(statistikDaten,$('statistik-modus').value,$('zeitraum').value);
    $('metric-laeufe').textContent=s.laeufe.length;
    $('metric-offen').textContent=s.erfolgreich+' vollständig erfolgreich · '+s.offen+' offen / ungeklärt';
    $('metric-rate').textContent=s.rate===null?'—':(100*s.rate).toLocaleString('de-DE',{maximumFractionDigits:1})+'%';
    $('metric-rate-detail').textContent=s.abgelegt+' / '+s.versuche+' abgeschlossene Objektversuche';
    $('metric-abgelegt').textContent=s.abgelegt;
    $('metric-abbruch').textContent=s.abbrueche;
    $('metric-skip').textContent=s.uebersprungen+' Objekte übersprungen';
    $('statistik-hinweis').textContent='Alle verfügbaren Laufprotokolle · '+s.historische.length+' ältere Abbruchmeldungen ohne vollständige Erfolgsdaten'+(statistikDaten.unlesbar?' · '+statistikDaten.unlesbar+' unlesbare Einträge':'');
    const obj=$('objekt-statistik'); obj.replaceChildren();
    for(const o of s.objekte) {
      const row=el('div','object-stat'), head=el('header'); head.append(el('span','',o.name.replaceAll('_',' ')),el('strong','',o.abgelegt+' / '+o.versuche));
      const bar=el('div','stack'), ok=el('span','ok'), fail=el('span','fail');
      ok.style.width=(o.versuche?100*o.abgelegt/o.versuche:0)+'%'; fail.style.width=(o.versuche?100*(o.versuche-o.abgelegt)/o.versuche:0)+'%';
      bar.append(ok,fail); row.append(head,bar); if(o.offen) row.append(el('small','',o.offen+' noch offen / ungeklärt')); obj.append(row);
    }
    if(!s.objekte.length) obj.append(el('p','empty','Noch keine Objektversuche in diesem Zeitraum.'));
    const fehler=$('fehler-statistik'); fehler.replaceChildren();
    for(const f of s.fehler) {
      const d=el('details','error-stat'), sum=el('summary'); sum.append(el('span','',f.art),el('span','error-count',f.anzahl+'×')); d.append(sum);
      d.append(el('p','', 'Objekte: '+(f.objekte.join(', ')||'Keinem Objekt zugeordnet')));
      for(const m of f.meldungen) d.append(el('p','',m));
      const hinweise={MotionFault:'Prüfansatz: Roboterzustand und Fehlerprotokoll prüfen; Grenzwerte nicht erhöhen.',UserAbort:'Bedienabbruch: Anlass mit der Person am Roboter klären.',ObjektNichtGreifbar:'Prüfansatz: Objektlage, freie Greiferwege und verfügbaren Ablageplatz anhand der Meldung prüfen.',RuntimeError:'Prüfansatz: Verbindung und ursprüngliche Fehlermeldung am Laborrechner prüfen.'};
      d.append(el('p','',hinweise[f.art]||'Prüfansatz: konkrete Meldung und betroffenen Lauf prüfen. Die Häufigkeit allein belegt keine Ursache.')); fehler.append(d);
    }
    if(!s.fehler.length) fehler.append(el('p','empty','Keine Fehler in den erfassten Läufen dieses Zeitraums.'));
    if(s.historische.length) { const d=el('details','error-stat'); d.append(el('summary','',s.historische.length+' historische Abbruchmeldungen')); s.historische.forEach(f=>d.append(el('p','',datum(f.zeit)+' · '+(f.objekt||'ohne Objekt')+' · '+f.art+': '+f.meldung))); fehler.append(d); }
    const t=$('lauf-tabelle'); t.replaceChildren();
    for(const l of s.laeufe) {
      const tr=el('tr'); const teile=l.objekte||[];
      const status=!l.ende?'Offen / ungeklärt':l.status==='abgebrochen'?'Abgebrochen':(l.fehler||[]).length?'Teilweise beendet':'Beendet';
      [datum(l.start),status,teile.map(o=>o.name).join(', ')||'—',teile.filter(o=>o.abgelegt).length+' / '+teile.length,l.dauer_s!==undefined?Math.round(l.dauer_s)+' s':'—'].forEach(v=>tr.append(el('td','',String(v))));
      const td=el('td'), details=el('details'); details.append(el('summary','','Ansehen'));
      details.append(el('p','','Commit: '+(l.commit||'unbekannt')+' · Lauf '+l.id));
      teile.forEach(o=>details.append(el('p','',(o.name||'unbekannt')+': '+(o.status!=='beendet'?'ungeklärt':o.abgelegt?'Ablage bestätigt':'keine Ablage bestätigt'))));
      (l.fehler||[]).forEach(f=>details.append(el('p','',f.art+': '+f.meldung))); td.append(details); tr.append(td); t.append(tr);
    }
    if(!s.laeufe.length) { const tr=el('tr'),td=el('td','empty','Keine Läufe im gewählten Zeitraum.');td.colSpan=6;tr.append(td);t.append(tr); }
  }
  $('statistik-neu').onclick=statistikLaden;
  $('zeitraum').onchange=statistikMalen;
  $('statistik-modus').onchange=statistikMalen;
  $('export').onclick=()=>{
    if(!statistikDaten)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(statistikDaten,null,2)],{type:'application/json'}));
    const a=el('a');a.href=url;a.download='panda-laeufe.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  setTimeout(statistikLaden, 2000);
  setInterval(()=>{if(!document.hidden)statistikLaden();},15000);

  // ---------- Ereignisse: Fehler, Warnungen und Ergebnisse des Roboters ----------
  // Vom Laborrechner (/ereignisse -> werkzeuge/pwa_ereignisse.py liest das Ende von logs/panda.log).
  // Bewertung und Erklärungen: Regel-Tabelle in ereignisse.js. Während eines Laufs alle 2 s, sonst
  // alle 15 s; der Laptop antwortet mit „unverändert“, wenn sich nichts getan hat (?seit=stand).
  const ereig = { daten: null, stand: '', busy: false, zeit: 0, auswahl: '', lief: null };
  const EREIG_STUFE = { fehler: 'Fehler', warnung: 'Warnung', info: 'Info', ok: 'OK' };
  async function ereignisseLaden() {
    if (ereig.busy || typeof PandaEreignisse === 'undefined') return;
    if (!direkt || !direktOk) {
      $('ereignis-stand').textContent = 'Ereignisse nur über die Direktverbindung zum Laborrechner – gerade nicht erreichbar.' + (ereig.daten ? ' Anzeige ist älter.' : '');
      return;
    }
    ereig.busy = true;
    ereig.zeit = Date.now();
    try {
      const d = await (await direktFetch('/ereignisse' + (ereig.stand ? '?seit=' + encodeURIComponent(ereig.stand) : ''), null, 15000)).json();
      if (!d.unveraendert) { ereig.daten = d; ereig.stand = d.stand || ''; }
      ereignisseMalen();
      $('ereignis-stand').textContent = 'Aus logs/panda.log · geprüft ' + new Date().toLocaleTimeString('de-DE') +
        (programmLaeuft ? ' · aktualisiert alle 2 s' : '') + (ereig.daten && ereig.daten.fehler ? ' · ' + ereig.daten.fehler : '');
    } catch (e) {
      $('ereignis-stand').textContent = 'Ereignisse nicht erreichbar (Panda Agent aktualisieren?).' + (ereig.daten ? ' Anzeige ist älter.' : '');
    } finally {
      ereig.busy = false;
    }
  }
  function ereignisseMalen() {
    const E = PandaEreignisse;
    const laeufe = (ereig.daten && ereig.daten.laeufe) || [];
    const wahl = $('ereignis-lauf');
    const schluessel = (l) => String(l.id || l.start);
    wahl.replaceChildren(...laeufe.map((l, i) => {
      const k = E.laufKopf(l, i === 0 && programmLaeuft);
      const o = el('option', '', (l.start ? String(l.start).slice(11, 16) : '?') + ' ' + k.text.split(' · ')[0].replace(/ \d\d:\d\d.*$/, '') + ' – ' + k.wort);
      o.value = schluessel(l);
      return o;
    }));
    // Ohne eigene Wahl folgt die Anzeige immer dem neuesten Lauf
    let lauf = laeufe.find(l => schluessel(l) === ereig.auswahl) || laeufe[0];
    if (!lauf) {
      $('ereignis-kopf').textContent = 'Keine Läufe im Protokoll gefunden.';
      $('ereignis-objekte').replaceChildren();
      $('ereignis-liste').replaceChildren();
      return;
    }
    wahl.value = schluessel(lauf);
    const neuester = lauf === laeufe[0];
    const k = E.laufKopf(lauf, neuester && programmLaeuft);
    const z = E.zaehlen(lauf);
    const kopf = $('ereignis-kopf');
    kopf.className = 'ereignis-kopf stufe-' + k.stufe;
    kopf.replaceChildren(el('strong', '', k.wort.charAt(0).toUpperCase() + k.wort.slice(1)), el('span', '', ' · ' + k.text),
      el('span', 'ereignis-zahl', (z.fehler ? z.fehler + ' Fehler' : 'keine Fehler') + ' · ' + (z.warnung ? z.warnung + ' Warnung' + (z.warnung > 1 ? 'en' : '') : 'keine Warnungen')));
    $('ereignis-objekte').replaceChildren(...(lauf.objekte || []).map((o) => {
      const r = E.objektZeile(o);
      const li = el('li', 'stufe-' + r.stufe);
      li.append(el('span', 'ereignis-marke', EREIG_STUFE[r.stufe] || r.stufe), el('strong', '', r.name), el('span', '', ' ' + r.text));
      if (r.tun) li.append(el('small', '', r.tun));
      return li;
    }));
    const nurWichtig = $('ereignis-wichtig').checked;
    // gleiche Meldungen direkt hintereinander zusammenfassen (z. B. mehrmals „Vorschließen gestoppt“)
    const zeilen = [];
    for (const m of lauf.meldungen || []) {
      const b = E.bewerten(m);
      if (nurWichtig && b.stufe !== 'fehler' && b.stufe !== 'warnung') continue;
      const vorige = zeilen[zeilen.length - 1];
      if (vorige && vorige.titel === b.titel && vorige.stufe === b.stufe) { vorige.anzahl++; vorige.bis = b.zeit; vorige.text = b.text; continue; }
      zeilen.push(Object.assign(b, { anzahl: 1, bis: null }));
    }
    $('ereignis-liste').replaceChildren(...zeilen.reverse().map((b) => {
      const li = el('li', 'ereignis stufe-' + b.stufe);
      li.append(el('time', '', String(b.bis || b.zeit || '').slice(0, 8)),   // bei mehreren: die letzte
        el('span', 'ereignis-marke', EREIG_STUFE[b.stufe] || b.stufe));
      const inhalt = el('div', 'ereignis-inhalt');
      inhalt.append(el('strong', '', b.titel + (b.anzahl > 1 ? ' (' + b.anzahl + '×, seit ' + String(b.zeit).slice(0, 5) + ')' : '')));
      if (b.erklaerung) inhalt.append(el('p', '', b.erklaerung));
      const roh = el('details');
      roh.append(el('summary', '', 'Meldung im Protokoll'), el('code', '', b.text + (b.zusatz ? '\n' + b.zusatz : '')));
      inhalt.append(roh);
      li.append(inhalt);
      return li;
    }));
    if (!zeilen.length) $('ereignis-liste').append(el('li', 'empty', nurWichtig ? 'Keine Fehler oder Warnungen in diesem Lauf.' : 'Keine Meldungen.'));
  }
  $('ereignis-lauf').onchange = () => {
    const laeufe = (ereig.daten && ereig.daten.laeufe) || [];
    const v = $('ereignis-lauf').value;
    ereig.auswahl = laeufe.length && v === String(laeufe[0].id || laeufe[0].start) ? '' : v;   // neuester = folgen
    ereignisseMalen();
  };
  $('ereignis-wichtig').onchange = () => { if (ereig.daten) ereignisseMalen(); };
  (function ereignisSchleife() {
    const takt = programmLaeuft ? 2000 : 15000;
    const wechsel = ereig.lief !== programmLaeuft;   // Start/Ende: sofort nachsehen
    if (!document.hidden && direkt && direktOk && (wechsel || Date.now() - ereig.zeit >= takt)) {
      ereig.lief = programmLaeuft;
      ereignisseLaden();
    }
    setTimeout(ereignisSchleife, 1000);
  })();

  // ---------- Lernstand: Wirkt das Lernen? (eigenes Fenster) ----------
  // Daten vom Laborrechner (/lernstand -> werkzeuge/pwa_lernstand.py, Datenbank nur lesend).
  // Nur über die Direktverbindung: enthält Werte aus der Datenbank, die nie über GitHub gehen.
  const lernDlg = $('lernstand');
  let lernDaten = null, lernBusy = false;
  const pz = (x) => (typeof x === 'number' && Number.isFinite(x)) ? Math.round(100 * x) + ' %' : '—';
  const mmText = (x) => (typeof x === 'number' && Number.isFinite(x)) ? x.toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' mm' : '—';
  const zahlText = (x) => (typeof x === 'number' && Number.isFinite(x)) ? x.toLocaleString('de-DE') : '—';
  const modellKurz = (m) => String(m || '?').replace(/\.pt$/, '');
  function laufZeit(lauf) {   // Kennung 20261209_131910 -> 09.12. 13:19
    const m = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})/.exec(String(lauf || ''));
    return m ? m[3] + '.' + m[2] + '. ' + m[4] + ':' + m[5] : String(lauf || '?');
  }

  async function lernstandLaden() {
    if (lernBusy) return;
    if (!direkt || !direktOk) {
      $('lern-stand').textContent = 'Nur über die Direktverbindung zum Laborrechner – gerade nicht erreichbar.';
      return;
    }
    lernBusy = true;
    $('lern-neu').disabled = true;
    $('lern-stand').textContent = 'Wird vom Laborrechner geladen …';
    try {
      lernDaten = await (await direktFetch('/lernstand', null, 25000)).json();
      $('lern-stand').textContent = 'Datenstand ' + datum(lernDaten.zeit) + (lernDaten.fehler ? ' · ' + lernDaten.fehler : '');
      lernstandMalen(lernDaten);
    } catch (e) {
      $('lern-stand').textContent = 'Lernstand nicht erreichbar (Panda Agent aktualisieren?). ' + (lernDaten ? 'Anzeige ist älter.' : '');
    } finally {
      lernBusy = false;
      $('lern-neu').disabled = false;
    }
  }

  function kachel(farbe, titel, wert, klein) {
    const k = el('article', 'metric' + (farbe ? ' ' + farbe : ''));
    k.append(el('span', '', titel), el('strong', '', wert), el('small', '', klein));
    return k;
  }
  function abschnitt(titel, erklaerung) {
    const s = el('section', 'lern-abschnitt');
    s.append(el('h3', '', titel));
    if (erklaerung) s.append(el('p', 'micro', erklaerung));
    return s;
  }
  function werteListe(paare) {   // [Bezeichnung, Wert] als zweispaltige Liste
    const dl = el('dl', 'kv');
    paare.filter(Boolean).forEach(([k, v]) => dl.append(el('dt', '', k), el('dd', '', String(v))));
    return dl;
  }
  function tabelle(kopf, zeilen) {
    const wrap = el('div', 'table-scroll');
    const t = el('table', 'lern-tabelle');
    const th = el('tr');
    kopf.forEach((k) => th.append(el('th', '', k)));
    const thead = el('thead'); thead.append(th);
    const tb = el('tbody');
    zeilen.forEach((z) => { const tr = el('tr'); z.forEach((v) => tr.append(el('td', '', String(v)))); tb.append(tr); });
    t.append(thead, tb);
    wrap.append(t);
    return wrap;
  }
  // Rangliste mit kleinen Balken (Gattungen, Klassen); eine Farbe, Zahl als Text daneben
  function rangliste(eintraege, wertVon, textVon) {
    const max = Math.max(1, ...eintraege.map(wertVon));
    const box = el('div', 'rang');
    eintraege.forEach((e) => {
      const zeile = el('div', 'rang-zeile');
      const balken = el('div', 'rang-balken'); const fuell = el('span');
      fuell.style.width = (100 * wertVon(e) / max) + '%';
      balken.append(fuell);
      zeile.append(el('span', 'rang-name', String(e.name).replaceAll('_', ' ')), balken, el('span', 'rang-zahl', textVon(e)));
      box.append(zeile);
    });
    if (!eintraege.length) box.append(el('p', 'empty', 'Keine Einträge.'));
    return box;
  }
  // Säulen je Lauf: Anteil „YOLO sicher“. Modellwechsel als Trennlinie mit Namen.
  function verlaufDiagramm(laeufe) {
    const box = el('div', 'lern-diagramm');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', 'Anteil YOLO sicher je Lauf, ' + laeufe.length + ' Läufe; Werte in der Tabelle darunter');
    const achse = el('div', 'lern-achse');
    ['100 %', '50 %', '0 %'].forEach((t) => achse.append(el('span', '', t)));
    const flaeche = el('div', 'lern-saeulen');
    let vorher = null;
    laeufe.forEach((l) => {
      if (vorher !== null && l.modell !== vorher) {
        const trenn = el('div', 'lern-wechsel');
        trenn.title = 'Neues Modell: ' + modellKurz(l.modell);
        trenn.append(el('span', '', modellKurz(l.modell)));
        flaeche.append(trenn);
      }
      vorher = l.modell;
      const s = el('div', 'lern-saeule');
      s.title = laufZeit(l.lauf) + ' · ' + modellKurz(l.modell) + '\nYOLO sicher: ' + l.yolo + ' von ' + l.objekte + ' (' + pz(l.anteil_yolo) + ')';
      s.tabIndex = 0;
      const f = el('span');
      f.style.height = Math.max(0, Math.min(100, 100 * (l.anteil_yolo || 0))) + '%';
      s.append(f);
      flaeche.append(s);
    });
    if (!laeufe.length) flaeche.append(el('p', 'empty', 'Noch keine Läufe mit Erkennungen.'));
    box.append(achse, flaeche);
    return box;
  }

  function lernstandMalen(d) {
    const ziel = $('lern-inhalt');
    ziel.replaceChildren();
    const db = d.datenbank || {};
    const erk = d.erkennung || {};
    const laeufe = erk.laeufe || [];
    const modelle = erk.modelle || [];
    const abl = d.ablage || {};
    const gr = (d.greifen || {}).griffe || null;
    const ab = (d.greifen || {}).abbrueche || {};
    const letzter = laeufe[laeufe.length - 1];
    const jetztM = modelle[modelle.length - 1];
    const vorM = modelle[modelle.length - 2];
    const ob = db.objekte || {};

    // Kernaussagen
    const k = el('div', 'metrics');
    k.append(
      kachel('blue', 'YOLO sicher (letzter Lauf)', letzter ? pz(letzter.anteil_yolo) : '—',
        jetztM ? 'Mit ' + modellKurz(jetztM.modell) + ' im Mittel ' + pz(jetztM.anteil_yolo) +
          (vorM ? ' · vorher (' + modellKurz(vorM.modell) + ') ' + pz(vorM.anteil_yolo) : '') : 'Noch keine Läufe'),
      kachel('green', 'Ablage genau (≤ 5 mm)', pz(abl.bis_5mm),
        abl.abstand_mm && abl.abstand_mm.n ? 'Median ' + mmText(abl.abstand_mm.median) + ' · ≤ 10 mm: ' + pz(abl.bis_10mm) + ' · ' + abl.abstand_mm.n + ' Teile' : 'Noch keine Ablage-Kontrollen'),
      kachel('', 'Griffe gehalten', gr ? gr.erfolg + ' / ' + gr.gesamt : '—',
        (gr ? gr.verrutscht + ' verrutscht · ' + gr.verloren + ' verloren · ' : '') + (ab.gesamt || 0) + ' Abbrüche (echte Läufe)'),
      kachel('coral', 'Trainingsmaterial', zahlText(ob.label_umriss),
        'Objekte mit Name und Umriss · ' + zahlText(ob.geprueft) + ' geprüft · ' + zahlText(ob.offen) + ' ohne Name'));
    ziel.append(k);

    // Erkennung je Lauf
    const s1 = abschnitt('Erkennung: lernt das eigene Modell?',
      'Je Lauf der Anteil der Teile, die YOLO selbst sicher erkannt hat (ohne GPT zu fragen). Steigen die Säulen nach einem neuen Modell, wirkt das Lernen. „YOLO = GPT“: GPT wurde gefragt und nannte dieselbe Klasse wie YOLO – ein Zeichen, dass YOLO oft schon richtig liegt, aber noch nicht sicher genug ist.');
    s1.append(verlaufDiagramm(laeufe));
    const det = el('details');
    det.append(el('summary', '', 'Tabelle je Lauf (' + laeufe.length + (erk.laeufe_gesamt > laeufe.length ? ' von ' + erk.laeufe_gesamt : '') + ')'));
    det.append(tabelle(['Lauf', 'Modell', 'Teile', 'YOLO sicher', 'GPT gefragt', 'YOLO = GPT', 'gewählt'],
      laeufe.slice().reverse().map((l) => [laufZeit(l.lauf), modellKurz(l.modell), l.objekte, l.yolo + ' (' + pz(l.anteil_yolo) + ')',
        l.gpt + (l.ohne_gpt ? ' (+' + l.ohne_gpt + ' ohne GPT)' : ''), l.yolo_gpt_einig + ' / ' + l.gpt_fertig, l.gewaehlt])));
    s1.append(det);
    if (modelle.length) {
      s1.append(tabelle(['Modell', 'Läufe', 'Teile', 'YOLO sicher'],
        modelle.map((m) => [modellKurz(m.modell), m.laeufe, m.objekte, m.yolo + ' (' + pz(m.anteil_yolo) + ')'])));
    }
    ziel.append(s1);

    // Datenbank
    const s2 = abschnitt('Datenbank: was ist gesammelt?',
      'Bilder und Objekte aus den Läufen sind das Material fürs Training. Nur Objekte mit Name (Label) und Umriss helfen dem Segmentierungsmodell.');
    const zwei = el('div', 'lern-zwei');
    const bi = db.bilder || {};
    const an = db.anfragen || {};
    const gat = db.gattungen || {};
    const kl = db.klassen || {};
    zwei.append(werteListe([
      ['Bilder', zahlText(bi.gesamt) + (bi.vollstaendig !== undefined ? ' (' + zahlText(bi.vollstaendig) + ' ganz beschriftet)' : '')],
      ['Objekte', zahlText(ob.gesamt)],
      ['… mit Name (Label)', zahlText(ob.label)],
      ['… mit Umriss', zahlText(ob.umriss)],
      ['… geprüft', zahlText(ob.geprueft)],
      ['… ohne Name (offen)', zahlText(ob.offen)],
      ['… verworfen (kein Teil)', zahlText(ob.verworfen)],
      ob.label_quelle && ['Name kam von', Object.entries(ob.label_quelle).map(([q, n]) => q + ' ' + n).join(' · ')],
    ]), werteListe([
      ['GPT-Anfragen', zahlText(an.gesamt)],
      ['… fertig', zahlText(an.fertig) + (an.dauer_mittel_s ? ' (Ø ' + an.dauer_mittel_s.toLocaleString('de-DE') + ' s)' : '')],
      ['… offen / läuft', zahlText(an.offen) + ' / ' + zahlText(an.laeuft)],
      ['… Fehler', zahlText(an.fehler) + (an.letzter_fehler ? ' (zuletzt: ' + an.letzter_fehler + ')' : '')],
      ['Klassen', zahlText(kl.gesamt) + (kl.ohne_beispiel ? ' (' + kl.ohne_beispiel + ' ohne Beispiel mit Umriss)' : '')],
      ['Gattungen fest', zahlText(gat.fest) + ' (' + zahlText(gat.nennungen_fest) + ' Nennungen)'],
      ['Gattungen Vorschlag', zahlText(gat.vorschlag) + ' (' + zahlText(gat.nennungen_vorschlag) + ' Nennungen)'],
      db.modell_neu && ['Neuestes Modell', modellKurz(db.modell_neu)],
    ]));
    s2.append(zwei);
    const drei = el('div', 'lern-zwei');
    const g1 = el('div'); g1.append(el('h4', '', 'Gattungen fest – häufigste'),
      rangliste(gat.top_fest || [], (e) => e.nennungen, (e) => e.nennungen + '×' + (e.namen ? ' · ' + e.namen + ' Namen' : '')));
    const g2 = el('div'); g2.append(el('h4', '', 'Gattungen Vorschlag – häufigste'),
      rangliste(gat.top_vorschlag || [], (e) => e.nennungen, (e) => e.nennungen + '×'));
    drei.append(g1, g2);
    s2.append(el('p', 'micro', 'Eine vorgeschlagene Gattung wird fest (und damit eine Klasse fürs Training), wenn GPT sie mehrmals nennt oder ein Mensch sie bestätigt.'));
    s2.append(drei);
    if ((kl.beispiele || []).length) {
      const wenig = kl.beispiele.slice().sort((a, b) => a.objekte - b.objekte).slice(0, 8);
      const g3 = el('div');
      g3.append(el('h4', '', 'Klassen mit den wenigsten Beispielen (brauchen mehr Bilder)'),
        rangliste(wenig, (e) => e.objekte, (e) => e.objekte + ' Objekte'));
      s2.append(g3);
    }
    ziel.append(s2);

    // Ablage
    const s3 = abschnitt('Ablage-Genauigkeit',
      'Nach jedem Ablegen fotografiert die Kamera die Ablage: Abstand = wie weit das Teil vom geplanten Platz liegt. Hand = wie weit der Greifer selbst vom Ziel war (Roboter/Kalibrierung); ist der Abstand viel größer als die Hand-Abweichung, verrutscht das Teil beim Loslassen oder Greifen.');
    const a = abl.abstand_mm || {};
    const h = abl.hand_mm || {};
    const dr = abl.drehung_grad || {};
    s3.append(werteListe([
      ['Kontrollen', zahlText(abl.eintraege) + ' (Teil gefunden: ' + zahlText(abl.gefunden) + ')'],
      ['Abstand Mittel / Median / Max', mmText(a.mittel) + ' / ' + mmText(a.median) + ' / ' + mmText(a.max)],
      ['Anteil ≤ 5 mm / ≤ 10 mm', pz(abl.bis_5mm) + ' / ' + pz(abl.bis_10mm)],
      ['Hand-Abweichung Mittel / Max', mmText(h.mittel) + ' / ' + mmText(h.max)],
      ['Drehung Median (Betrag)', (typeof dr.median === 'number' ? dr.median.toLocaleString('de-DE') + '°' : '—')],
    ]));
    if ((abl.je_lauf || []).length > 1) {
      const d2 = el('details');
      d2.append(el('summary', '', 'Je Lauf'));
      d2.append(tabelle(['Lauf', 'Teile', 'Median', 'Mittel', 'Max'],
        abl.je_lauf.slice().reverse().map((l) => [laufZeit(l.lauf), l.n, mmText(l.median), mmText(l.mittel), mmText(l.max)])));
      s3.append(d2);
    }
    if ((abl.letzte || []).length) {
      s3.append(el('h4', '', 'Letzte Ablagen'));
      s3.append(tabelle(['Zeit', 'Teil', 'Abstand', 'dx / dy', 'Drehung', 'Hand dx / dy'],
        abl.letzte.map((e) => [String(e.zeit || '').slice(5, 16), (e.nr ? e.nr + ': ' : '') + String(e.klasse || '?').replaceAll('_', ' '),
          e.gefunden ? mmText(e.abstand_mm) : 'nicht gefunden',
          e.gefunden ? mmText(e.dx_mm) + ' / ' + mmText(e.dy_mm) : '—',
          typeof e.drehung_grad === 'number' ? e.drehung_grad.toLocaleString('de-DE') + '°' : '—',
          mmText(e.hand_dx_mm) + ' / ' + mmText(e.hand_dy_mm)])));
    }
    ziel.append(s3);

    // Greifen
    const s4 = abschnitt('Greifen & Abbrüche',
      'Griffe: Teile, die gefasst und getragen wurden (Tabelle griffe). Fehlgriffe vor dem Tragen und andere Abbrüche stehen in abbrueche.jsonl (nur echte Läufe, ohne Testmodus). Einzelheiten je Lauf: Abschnitt „Auswertung“.');
    s4.append(werteListe([
      gr && ['Griffe', gr.gesamt + ' · gehalten ' + gr.erfolg + ' (' + pz(gr.quote) + ') · verrutscht ' + gr.verrutscht + ' · verloren ' + gr.verloren],
      gr && gr.name_quelle && ['Name beim Greifen von', Object.entries(gr.name_quelle).map(([q, n]) => q + ' ' + n).join(' · ')],
      ['Abbrüche', zahlText(ab.gesamt) + ' (Teil übersprungen: ' + zahlText(ab.uebersprungen) + ', Lauf beendet: ' + zahlText(ab.lauf_beendet) + ')'],
    ]));
    if ((ab.arten || []).length) s4.append(rangliste(ab.arten.map((x) => ({ name: x.art, anzahl: x.anzahl })), (e) => e.anzahl, (e) => e.anzahl + '×'));
    (ab.letzte || []).forEach((x) => s4.append(el('p', 'micro', datum(x.zeit) + ' · ' + (x.objekt || 'ohne Teil') + ' · ' + x.art + (x.uebersprungen ? ' (übersprungen)' : '') + ': ' + x.meldung)));
    ziel.append(s4);
  }

  $('lernstand-auf').onclick = () => {
    if (!hasCfg()) return openSettings();
    if (!lernDlg.open) lernDlg.showModal();
    lernstandLaden();
  };
  $('lern-zu').onclick = () => lernDlg.close();
  $('lern-neu').onclick = lernstandLaden;
