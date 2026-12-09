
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
  const camImg = $('cam-img');
  const camText = $('cam-text');
  const camLive = $('cam-live');
  let camSrc = '';
  let camOk = false;
  function camShow(ok, text) {
    camOk = ok;
    camImg.hidden = !ok;
    camLive.hidden = !ok;
    camText.textContent = text || '';
    $('kamera-status').textContent = ok ? 'Liveübertragung aktiv' : 'Kein Livebild';
  }
  let camErr = false;
  let lastState = '';
  camImg.onload = () => camShow(true);
  camImg.onerror = () => { camErr = true; camShow(false, 'Kamera nicht erreichbar – neuer Versuch …'); };
  function setCamera(kamera, online) {
    if (!online || !kamera || !kamera.url) {
      camSrc = '';
      camImg.removeAttribute('src');
      camShow(false, online ? 'Kamera-Tunnel startet …' : 'Laptop offline – kein Kamerabild');
      return;
    }
    const src = kamera.url + '/stream?key=' + encodeURIComponent(kamera.key);
    if (src !== camSrc) {
      camSrc = src;
      camErr = false;
      camShow(false, 'Kamera wird verbunden …');
      camImg.src = src;
    }
  }
  // Abgerissenen Strom (z. B. beim Programmstart) alle 5 s neu verbinden
  setInterval(() => {
    if (!camSrc || camOk) return;
    if (!camErr && camImg.naturalWidth > 0) { camShow(true); return; }
    camErr = false;
    camImg.src = camSrc + '&t=' + Date.now();
  }, 5000);
  function reconnectCamera() {
    if (!camSrc) return;
    camErr = false;
    camShow(false, 'Kamera wird neu verbunden …');
    camImg.src = camSrc + '&t=' + Date.now();
  }

  // ---------- Fragen des Programms (Bestätigung, Übersicht, Ablageplan) ----------
  const fernDlg = $('fern');
  let fernId = null;          // angezeigte Frage
  let fernWahl = [];          // Übersicht: gewählte Nummern in Reihenfolge
  let fernSendet = false;
  let programmLaeuft = false;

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
      fernWahl = (frage.vorwahl || []).slice();
      const los = knopf('Los', 'gruen', () => fernAntwort('ok', fernWahl), !fernWahl.length);
      const umschalten = (nr) => {
        const j = fernWahl.indexOf(nr);
        if (j >= 0) fernWahl.splice(j, 1); else fernWahl.push(nr);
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
        if (fernId === id) { fernDlg.close(); }
        setStatus('Antwort übergeben', 'ok');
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

  function frageAnwenden(frage) {
    const id = frage && frage.id ? String(frage.id) : null;
    if (id === fernId || fernSendet) return;
    fernId = id;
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
      frageAnwenden(await readJson('anfrage.json'));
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
        return await r.json();
      } catch (e) {
        direktOk = false;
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
      if (vorher !== programmLaeuft) reconnectCamera();
      zeigeLauf(z.letzterLauf, programmLaeuft);
      if (z.frage && z.frage.bild) {
        z.frage.bild_url = direkt.url + '/frage.jpg?id=' + encodeURIComponent(z.frage.id) + '&key=' + encodeURIComponent(direkt.key);
      }
      frageAnwenden(z.frage);
    } catch (e) {
      direktOk = false;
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
      if (!direkt) direktOk = false;
      setCamera(status && status.kamera, online);
      if (!direktOk) {
        // Notweg über GitHub: Status, letzter Lauf und Fragen von dort
        const state = status ? String(status.state) : '';
        zeigeLauf(status && status.letzterLauf, /läuft/i.test(state));
        programmLaeuft = online && /läuft/i.test(state);
        fernPruefen();
        if (lastState && state !== lastState) reconnectCamera();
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
