/* Ereignisse des Roboters verständlich machen: Regel-Tabelle (Muster -> Titel, Erklärung, Schwere),
   gemeinsam im Browser und in Offline-Tests verwendet. Die Daten kommen vom Laborrechner
   (/ereignisse -> v2/werkzeuge/pwa_ereignisse.py liest das Ende von logs/panda.log).

   Neue Meldung erklären: eine Zeile in REGELN ergänzen (erste passende Regel gilt, Reihenfolge
   zählt: speziellere Muster nach oben). stufe/titel/erklaerung dürfen Funktionen des Treffers m
   sein; nurLog: 'WARNING' lässt die Regel nur für Zeilen dieser Logstufe gelten.
   Schwere: 'fehler' (rot), 'warnung' (gelb), 'info' (grau), 'ok' (grün). */
(function (root) {
  // Gründe für Abbrüche/ausgelassene Teile -> was man tun kann (auch für „Objekt N abgebrochen“)
  const GRUENDE = [
    { muster: /Kein Ablageplatz|kein freier Platz/i, tun: 'Auf der Ablage ist kein (berührungsfreier) Platz mehr. Ablage leeren/vergrößern oder weniger Teile wählen.' },
    { muster: /Nachbar|streifen|Nachbarn wegräumen/i, tun: 'Ein Nachbarteil ist im Weg. Nachbarn mit auswählen (wird dann vorher abgeräumt) oder von Hand wegräumen.' },
    { muster: /Griff nicht sicher|nicht sauber gefasst|im Greifer bewegt/i, tun: 'Teil wurde nicht sauber gefasst und losgelassen. Lage prüfen, ggf. flacher/anders hinlegen.' },
    { muster: /passt nicht in den Greifer|nicht zwischen die Finger/i, tun: 'Teil ist für den Greifer zu breit. Anders hinlegen (schmale Seite zum Greifer) oder weglassen.' },
    { muster: /ragt aus dem Kamerabild/i, tun: 'Teil liegt am Bildrand. Ganz ins Bild legen und neu starten.' },
    { muster: /nicht wiederzufinden|neben der Stelle aus der Übersicht|verschoben/i, tun: 'Teil liegt nicht mehr dort, wo die Übersicht es sah (verschoben, verwechselt?). Neu erkennen und neu starten.' },
    { muster: /zu nah|Roboterachse|zu weit weg|Reichweite/i, tun: 'Teil liegt außerhalb der Reichweite. Weiter in die Mitte des Arbeitsraums legen.' },
    { muster: /Bahnsuche|Gelenk|keine exakte Gelenklösung|springen|Endeffektor käme|Flansch käme|nicht planbar/i, tun: 'Kein fahrbarer Weg gefunden. Teil etwas näher zur Mitte/anders gedreht hinlegen.' },
    { muster: /Kraftanstieg|Kontakt beim Eintauchen/i, tun: 'Finger stießen beim Absenken auf etwas. Liegt das Teil schief oder ein Nachbar zu nah? Arbeitsraum prüfen.' },
    { muster: /reflex|Kollision|violation/i, tun: 'Der Roboter hat zur Sicherheit gestoppt. Arbeitsraum prüfen, Arm ggf. in Desk freigeben, dann neu starten.' },
    { muster: /Tiefe/i, tun: 'Kamera sah keine gültige Tiefe (Spiegelung, zu dunkel, zu flach?). Licht/Lage prüfen, neu starten.' },
    { muster: /zu schwer|rutschig/i, tun: 'Teil ist für diesen Griff zu schwer oder zu glatt. Weglassen oder anders hinlegen.' },
    { muster: /Ziel .*verfehlt|nicht erreicht/i, tun: 'Der Arm kam nicht ans Ziel. Arbeitsraum prüfen und neu starten; bei Wiederholung Bescheid geben.' },
  ];
  function tunFuer(text) {
    const g = GRUENDE.find(g => g.muster.test(text));
    return g ? g.tun : 'Grund lesen; Ursache beheben und neu starten.';
  }
  const REFLEXE = {
    joint_velocity_violation: 'Gelenk zu schnell', cartesian_reflex: 'Kraft/Kollision gespürt',
    power_limit_violation: 'Leistungsgrenze', communication_constraints_violation: 'Steuertakt gestört',
    self_collision_avoidance_violation: 'Arm käme sich selbst zu nah', joint_reflex: 'Kraft an einem Gelenk',
  };
  const reflexText = (s) => (String(s || '').match(/[a-z_]+_(?:violation|reflex)/g) || [])
    .map(r => REFLEXE[r] || r).filter((x, i, a) => a.indexOf(x) === i).join(', ');
  const zahl = (s) => Number(String(s).replace(',', '.'));

  const REGELN = [
    // ---------- Fehler ----------
    { muster: /Unerwarteter Programmfehler/, stufe: 'fehler', titel: 'Programmfehler (Absturz)',
      erklaerung: 'Das Programm ist an einem Fehler im Code abgestürzt. Der Arm steht. Meldung an die Entwickler geben; Arm ggf. in Desk sichern, dann neu starten.' },
    { muster: /Reflex direkt beim Losfahren/, stufe: 'warnung', titel: 'Reflex beim Losfahren – wird wiederholt',
      erklaerung: 'Vermutlich ein verspäteter Steuertakt, keine Kollision. Das Programm quittiert selbst und versucht es erneut. Nur bei Häufung melden.' },
    { muster: /^Abbruch per Strg\+C|^Abbruch: Abbruch über die PWA|Nach dem Benutzerabbruch/, stufe: 'info', titel: 'Von Hand abgebrochen',
      erklaerung: 'Der Lauf wurde absichtlich gestoppt (Stopp-Knopf oder Strg+C). Arm-Lage prüfen.' },
    { muster: /^Abbruch: Ablageplan abgelehnt|^Abbruch: Keine Auswahl/, stufe: 'info', titel: 'Lauf beendet (Auswahl/Plan abgelehnt)',
      erklaerung: 'In der Abfrage wurde abgelehnt oder nichts gewählt. Kein Fehler.' },
    { muster: /^Abbruch: (.*)/, stufe: 'fehler', titel: 'Lauf abgebrochen', erklaerung: (m) => tunFuer(m[1]) },
    { muster: /^Objekt (\d+) abgebrochen: (.*)/, stufe: 'fehler', titel: (m) => 'Teil ' + m[1] + ' der Reihe ausgelassen',
      erklaerung: (m) => tunFuer(m[2]) + ' Der Lauf geht mit dem nächsten Teil weiter.' },
    { muster: /manual error recovery required/, stufe: 'fehler', titel: 'Roboter braucht Freigabe in Desk',
      erklaerung: 'In Desk (Browser) den Fehler quittieren bzw. Arm entsperren, dann neu starten.' },
    { muster: /Verbindung zum Roboter gestört/, stufe: 'fehler', titel: 'Verbindung zum Roboter gestört',
      erklaerung: 'Netzwerk zum Roboter kurz weg. Einfach neu starten; bei Wiederholung Kabel/Desk prüfen.' },
    { muster: /fährt der Arm nicht automatisch weiter/, stufe: 'fehler', titel: 'Arm steht – bitte prüfen',
      erklaerung: 'Nach dem Fehler bewegt sich der Arm nicht von selbst. Ursache ansehen; Arm bei Bedarf per Hand (Desk) in Sicherheit bringen.' },
    { muster: /Home-Position nach dem Abbruch nicht erreicht/, stufe: 'fehler', titel: 'Home-Position nicht erreicht',
      erklaerung: 'Der Arm konnte nach dem Abbruch nicht heimfahren. Bitte per Hand (Desk) in Sicherheit bringen.' },
    { muster: /motion aborted by reflex!(.*)/, stufe: 'fehler', titel: (m) => 'Sicherheitsstopp' + (reflexText(m[1]) ? ': ' + reflexText(m[1]) : ''),
      erklaerung: 'Der Roboter hat zur Sicherheit gestoppt. Arbeitsraum prüfen; Arm ggf. in Desk freigeben (Fehler quittieren).' },
    { muster: /^Fehler: (.*)/, stufe: 'fehler', titel: 'Fehler', erklaerung: (m) => tunFuer(m[1]) },

    // ---------- Warnungen ----------
    { muster: /Eigene Bahnführung abgeschaltet/, stufe: 'warnung', titel: 'Bahnführung umgestellt',
      erklaerung: 'Wegen Takt-Aussetzern fährt das Programm bis zum Ende mit der Standard-Steuerung. Kein Eingreifen nötig.' },
    { muster: /Sollwert-Takt setzte einmal ([\d.]+) ms aus/, stufe: 'warnung', titel: (m) => 'Steuertakt-Aussetzer (' + m[1] + ' ms)',
      erklaerung: 'Der Rechner hat einen Steuertakt verpasst. Einmal: unkritisch. Häufig: Rechner entlasten (andere Programme schließen) bzw. BAHNFUEHRUNG = "panda_py" setzen.' },
    { muster: /Kameradienst (ausgefallen|ist nicht bereit)/, stufe: 'warnung', titel: 'Kameradienst ausgefallen',
      erklaerung: 'Fotos werden einzeln gemacht (etwas langsamer). Kein Eingreifen nötig; bei Häufung Kamera-USB prüfen.' },
    { muster: /Vorschließen auf (\d+) mm .* nicht fertig/, stufe: 'warnung', titel: 'Vorschließen gestoppt',
      erklaerung: 'Die Finger stießen beim Vorschließen an – das Teil ist unten breiter als gemessen. Es wird trotzdem gegriffen; nur bei Häufung Teil prüfen.' },
    { muster: /Kontakt beim Eintauchen/, stufe: 'warnung', titel: 'Kontakt beim Eintauchen – zweiter Versuch',
      erklaerung: 'Die Finger berührten etwas oberhalb der Greifhöhe. Das Programm versucht es noch einmal. Bei Wiederholung: Teil schief oder Nachbar zu nah?' },
    { muster: /schmaler als erwartet/, stufe: 'warnung', titel: 'Griff schmaler als erwartet',
      erklaerung: 'Weiches oder hohles Teil? Das Probe-Anheben entscheidet. Kein Eingreifen nötig.' },
    { muster: /breiter als erwartet/, stufe: 'warnung', titel: 'Griff breiter als erwartet',
      erklaerung: 'Das Teil sitzt anders im Greifer als geplant. Das Probe-Anheben entscheidet.' },
    { muster: /^Griff nicht sicher/, stufe: 'warnung', titel: 'Griff nicht sicher – Teil wird übersprungen',
      erklaerung: 'Teil nicht sauber gefasst; es wird losgelassen. Lage des Teils prüfen.' },
    { muster: /Griffwächter: Teil hat sich im Greifer bewegt/, stufe: 'warnung', titel: 'Teil rutscht im Greifer',
      erklaerung: 'Beim Tragen bewegte sich das Teil. Ablage danach kurz ansehen.' },
    { muster: /^Ablage-Kontrolle (\d+): liegt ([\d.,]+) mm/, stufe: (m) => zahl(m[2]) > 10 ? 'warnung' : 'ok',
      titel: (m) => (zahl(m[2]) > 10 ? 'Ablage ungenau: ' : 'Ablage genau: ') + 'Teil ' + m[1] + ', ' + m[2] + ' mm daneben',
      erklaerung: (m) => zahl(m[2]) > 10 ? 'Mehr als 10 mm neben der Planstelle. Ansehen: Teil verrutscht? Bei Häufung Kalibrierung prüfen.' : 'Teil liegt wie geplant.' },
    { muster: /^Ablage-Kontrolle (\d+): Teil im Ablagefoto nicht/, stufe: 'warnung', titel: (m) => 'Ablage von Teil ' + m[1] + ' nicht nachprüfbar',
      erklaerung: 'Im Kontrollfoto nicht gefunden. Kurz nachsehen, ob das Teil richtig liegt.' },
    { muster: /^Ablageplan: nur (\d+) von (\d+) Objekt/, stufe: 'warnung', titel: (m) => 'Nur ' + m[1] + ' von ' + m[2] + ' Teilen passen',
      erklaerung: 'Die übrigen werden ausgelassen (Grund in der Meldung). Ablage leeren/vergrößern oder Nachbarn mit auswählen.' },
    { muster: /nicht greifbar, Nachbar im Weg: (.*)/, stufe: 'warnung', titel: 'Nicht greifbar – Nachbar im Weg',
      erklaerung: (m) => 'Im Weg: ' + m[1] + '. Nachbarn mit auswählen (wird dann vorher abgeräumt) oder wegräumen.' },
    { muster: /laut Vorprüfung nicht greifbar \((.*)\) – versuche es trotzdem/, stufe: 'warnung', titel: 'Vorprüfung: eher nicht greifbar',
      erklaerung: (m) => 'Grund: ' + m[1] + '. Das Programm versucht es trotzdem; misslingt es, wird das Teil ausgelassen.' },
    { muster: /Geplante Ablagestelle .* passt nicht mehr|Nach der Nahaufnahme: das Teil käme an der Ablagestelle/, stufe: 'info', titel: 'Ablagestelle angepasst',
      erklaerung: 'Das Programm nimmt eine andere freie Stelle. Kein Eingreifen nötig.' },
    { muster: /Fahrt „(\S+)“ lief bis ([\d.]+) mm neben der Bahn/, stufe: 'warnung', titel: (m) => 'Bahnabweichung ' + m[2] + ' mm – langsamer',
      erklaerung: 'Der Arm wich vom geplanten Weg ab; Fahrten dieser Art laufen jetzt langsamer. Kein Eingreifen nötig.' },
    { muster: /Ablagefläche.*(?:nicht|in keinem Suchfoto) ganz zu sehen/, stufe: 'warnung', titel: 'Ablage nicht ganz im Bild',
      erklaerung: 'Nur der sichtbare Teil der Ablage wird genutzt. Ablage näher zur Mitte legen.' },
    { muster: /Greifer hält (noch etwas|das Teil noch|noch ein Teil)/, stufe: 'warnung', titel: 'Greifer hält noch ein Teil',
      erklaerung: 'Teil ggf. von Hand abnehmen („Greifer öffnen“ – dabei festhalten).' },
    { muster: /Greifer wird geöffnet – ein gehaltenes Teil fällt/, stufe: 'warnung', titel: 'Teil fällt herunter',
      erklaerung: 'Der Greifer öffnet mit Teil. Teil auffangen bzw. danach aufheben.' },
    { muster: /Objekt ragt aus dem Kamerabild/, stufe: 'warnung', titel: 'Teil ragt aus dem Bild',
      erklaerung: 'Größe/Form unvollständig. Teil besser ganz ins Bild legen.' },
    { muster: /^Foto aus der Suchpose/, stufe: 'info', titel: 'Foto aus der Suchpose verwendet',
      erklaerung: 'Über dem Teil war kein eigenes Foto möglich; das Programm nimmt das Foto aus dem Suchlauf. Kein Eingreifen nötig.' },
    { muster: /GPT-Dienst/, stufe: 'warnung', titel: 'GPT nicht erreichbar',
      erklaerung: 'Objektnamen von GPT fehlen (Internet/Schlüssel?). Der Lauf geht weiter.' },
    { muster: /gescheitert|nicht planbar|nicht möglich|nicht angefahren|nicht (?:.* )?fahrbar|Kein Weg nach oben/, nurLog: 'WARNING', stufe: 'info', titel: 'Ausweichweg',
      erklaerung: 'Ein Weg ging nicht; das Programm nimmt einen anderen. Kein Eingreifen nötig.' },

    // ---------- Info ----------
    { muster: /^===== Start (\S+) =====/, stufe: 'info', titel: (m) => 'Start: ' + (SKRIPTE[m[1]] || m[1]), erklaerung: '' },
    { muster: /^Gewählt \(in dieser Reihenfolge\): (.*)/, stufe: 'info', titel: 'Auswahl', erklaerung: (m) => m[1] },
    { muster: /^Ablageplan-Rechenzeit: (.*)/, stufe: 'info', titel: 'Ablageplan berechnet', erklaerung: '' },
    { muster: /^Fahrten: (\d+), größte Bahnabweichung ([\d.]+) mm/, stufe: (m) => zahl(m[2]) > 10 ? 'warnung' : 'ok',
      titel: (m) => m[1] + ' Fahrten, größte Bahnabweichung ' + m[2] + ' mm', erklaerung: '' },
    { muster: /^Alle (\d+) gewählten Objekte bearbeitet/, stufe: 'ok', titel: 'Lauf fertig', erklaerung: '' },
    { muster: /^Nach dem Abbruch in der Home-Position/, stufe: 'info', titel: 'Arm wieder in Home-Position', erklaerung: '' },
    { muster: /^Bericht zum Lauf/, stufe: 'info', titel: 'Bericht wird erstellt', erklaerung: 'Unter „Bericht“ abrufbar, sobald fertig.' },
  ];
  const SKRIPTE = {
    panda_kamera_hoch: 'Programm (Aufräumen)', objekt_einlernen: 'Objekt einlernen', panda_park: 'Parken',
    panda_home: 'Home-Position', panda_oeffnen_home: 'Greifer öffnen + Home', panda_greifer_oeffnen: 'Greifer öffnen',
  };
  const STUFE_LOG = { ERROR: 'fehler', CRITICAL: 'fehler', WARNING: 'warnung', INFO: 'info' };

  // Eine Logmeldung {zeit, stufe, text, zusatz} -> {zeit, stufe, titel, erklaerung, text, zusatz}
  function bewerten(meldung) {
    const text = String(meldung && meldung.text || '');
    const wert = (x, m) => typeof x === 'function' ? x(m) : x;
    for (const r of REGELN) {
      if (r.nurLog && meldung.stufe !== r.nurLog) continue;   // Regel nur für diese Logstufe
      const m = r.muster.exec(text);
      if (m) return { zeit: meldung.zeit, stufe: wert(r.stufe, m), titel: wert(r.titel, m), erklaerung: wert(r.erklaerung, m), text, zusatz: meldung.zusatz || null };
    }
    const stufe = STUFE_LOG[meldung && meldung.stufe] || 'info';
    return { zeit: meldung && meldung.zeit, stufe, titel: stufe === 'fehler' ? 'Fehler' : stufe === 'warnung' ? 'Warnung' : 'Hinweis',
      erklaerung: stufe === 'info' ? '' : tunFuer(text), text, zusatz: (meldung && meldung.zusatz) || null };
  }

  const mm = (x) => (Math.round(x * 10) / 10).toLocaleString('de-DE') + ' mm';
  // Ergebnis eines Objekts als eine Zeile
  function objektZeile(o) {
    const name = (o.nr != null ? o.nr + ': ' : '') + (o.klasse || 'Teil');
    if (o.ergebnis === 'abgelegt') {
      const a = typeof o.abweichung_mm === 'number';
      return { stufe: a && o.abweichung_mm > 10 ? 'warnung' : 'ok', name,
        text: 'abgelegt' + (a ? ', ' + mm(o.abweichung_mm) + ' neben dem Plan' : o.grund ? ' (' + o.grund + ')' : '') };
    }
    if (o.ergebnis === 'ausgelassen') return { stufe: 'warnung', name, text: 'ausgelassen: ' + (o.grund || 'ohne Angabe'), tun: tunFuer(o.grund || '') };
    if (o.ergebnis === 'abbruch') return { stufe: 'fehler', name, text: 'Lauf brach hier ab: ' + (o.grund || ''), tun: tunFuer(o.grund || '') };
    if (o.ergebnis === 'laeuft') return { stufe: 'info', name, text: 'wird gerade bearbeitet …' };
    return { stufe: 'info', name, text: 'Ergebnis unklar (Lauf endete ohne Rückmeldung)' };
  }

  const ERGEBNIS = {
    fertig: ['ok', 'fertig'], beendet: ['ok', 'beendet'], abbruch: ['fehler', 'abgebrochen'], fehler: ['fehler', 'abgestürzt'],
  };
  // Kopfzeile eines Laufs. laeuft: Programm läuft gerade (nur für den jüngsten Lauf sinnvoll)
  function laufKopf(lauf, laeuft) {
    const [stufe, wort] = lauf.ergebnis === 'offen' ? (laeuft ? ['info', 'läuft'] : ['info', 'ohne Abschluss']) : (ERGEBNIS[lauf.ergebnis] || ['info', lauf.ergebnis || '?']);
    const uhr = (s) => (s ? String(s).slice(11, 16) : '?');
    const teile = [(SKRIPTE[lauf.skript] || lauf.skript) + ' ' + uhr(lauf.start) + (lauf.ende && lauf.ende !== lauf.start ? '–' + uhr(lauf.ende) : '') + ' Uhr'];
    const obj = lauf.objekte || [];
    const ab = obj.filter(o => o.ergebnis === 'abgelegt').length;
    if (obj.length) teile.push(ab + ' von ' + obj.length + ' Teilen abgelegt');
    if (lauf.fahrten) teile.push(lauf.fahrten.anzahl + ' Fahrten, größte Bahnabweichung ' + mm(lauf.fahrten.max_mm));
    if (lauf.ablageplan) teile.push('Ablageplan ' + String(lauf.ablageplan.sekunden).replace('.', ',') + ' s');
    return { stufe, wort, text: teile.join(' · ') };
  }

  // Zählt Fehler/Warnungen eines Laufs (für das Abzeichen im Kopf)
  function zaehlen(lauf) {
    const z = { fehler: 0, warnung: 0 };
    for (const m of lauf.meldungen || []) { const s = bewerten(m).stufe; if (s in z) z[s]++; }
    return z;
  }

  const api = { REGELN, GRUENDE, bewerten, objektZeile, laufKopf, zaehlen, tunFuer };
  if (typeof module !== 'undefined') module.exports = api;
  else root.PandaEreignisse = api;
})(globalThis);
