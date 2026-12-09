const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const E=require('../ereignisse.js');

const b=(stufe,text)=>E.bewerten({zeit:'13:50:09',stufe,text});

test('Regel-Tabelle: echte Logzeilen bekommen Titel, Schwere und Erklärung',()=>{
  const faelle=[
    ['WARNING','Bewegung abgebrochen: libfranka: Move command aborted: motion aborted by reflex! ["cartesian_reflex"]','fehler',/Sicherheitsstopp: Kraft\/Kollision/,/Desk/],
    ['ERROR','Abbruch: über das Objekt und hinunter bis kurz darüber (durchgehend) nicht erreicht (cartesian_reflex, reflex, robot_mode_reflex).','fehler',/Lauf abgebrochen/,/Sicherheit gestoppt/],
    ['ERROR','Objekt 4 abgebrochen: Griff nicht sicher: Finger bei 48.0 mm, erwartet 31.5 mm (±10 mm) – Teil nicht sauber gefasst (F12).','fehler',/Teil 4 der Reihe ausgelassen/,/nicht sauber gefasst/],
    ['ERROR','Objekt 2 abgebrochen: Greifen nicht möglich: beim Greifen würde die Hand 4: objekt (überlappt neben Hand/Kamera, nötig 1.5 cm; 2.0 cm über der Handunterkante) streifen – erst den Nachbarn wegräumen.','fehler',/ausgelassen/,/Nachbarn mit auswählen/],
    ['ERROR','Unerwarteter Programmfehler – Programm beendet:','fehler',/Programmfehler/,/Entwickler/],
    ['ERROR','Abbruch: Abbruch über die PWA.','info',/Von Hand/,/absichtlich/],
    ['WARNING','hoch auf 10 cm, hinüber zur Ablage (Teil um -102° gedreht) und hinunter (durchgehend): Sollwert-Takt setzte einmal 12.5 ms aus (Soll 1 ms).','warnung',/Steuertakt-Aussetzer \(12.5 ms\)/,/unkritisch/],
    ['WARNING','Kameradienst ausgefallen – Fotos wieder einzeln.','warnung',/Kameradienst ausgefallen/,/Kein Eingreifen/],
    ['WARNING','Vorschließen auf 57 mm nach 0.7 s nicht fertig – Finger stoßen wohl an (Teil auf Greifhöhe breiter als gemessen). Greifer gestoppt, greife direkt.','warnung',/Vorschließen gestoppt/,/trotzdem gegriffen/],
    ['WARNING','Kontakt beim Eintauchen 16 mm über der Greifhöhe (Kraftanstieg) – fahre zurück und versuche es einmal mit frisch gemessener Ruhekraft.','warnung',/zweiter Versuch/,/noch einmal/],
    ['WARNING','Finger bei 36.3 mm, schmaler als erwartet (56.7 mm) – weiches/hohles Teil? Das Probe-Anheben entscheidet.','warnung',/schmaler/,/Probe-Anheben/],
    ['WARNING','Ablage-Kontrolle 10: liegt 21 mm neben dem Plan (x -11, y -18 mm), Drehung +3°; Hand stand 2 mm neben der Planstelle.','warnung',/ungenau: Teil 10, 21 mm/,/10 mm/],
    ['INFO','Ablage-Kontrolle 14: liegt 3 mm neben dem Plan (x +1, y -3 mm), Drehung -15°; Hand stand 2 mm neben der Planstelle.','ok',/genau: Teil 14, 3 mm/,/wie geplant/],
    ['WARNING','Objekt 9 (objekt): nicht greifbar, Nachbar im Weg: 26: objekt','warnung',/Nachbar im Weg/,/Nachbarn mit auswählen/],
    ['WARNING','Ablageplan: nur 0 von 1 Objekt(en) passen auf die Fläche. Nicht: 12: objekt (nicht greifbar, Nachbar im Weg: 11: objekt)','warnung',/Nur 0 von 1 Teilen/,/ausgelassen/],
    ['WARNING','Gelenkfahrt nach Hause gescheitert (Endeffektor käme bei 0% des Weges auf 0.1 m (Minimum 0.15 m).) – fahre erst senkrecht auf 30 cm und versuche es erneut.','info',/Ausweichweg/,/Kein Eingreifen/],
    ['INFO','Fahrten: 7, größte Bahnabweichung 5.3 mm, im Mittel 3.9 mm; gesenkte Geschwindigkeiten: keine','ok',/7 Fahrten, größte Bahnabweichung 5.3 mm/,/^$/],
  ];
  for (const [stufe,text,soll,titel,erkl] of faelle) {
    const r=b(stufe,text);
    assert.equal(r.stufe,soll,text);assert.match(r.titel,titel,text);assert.match(r.erklaerung,erkl,text);assert.equal(r.text,text);
  }
});
test('Unbekannte Meldung: Schwere aus der Logstufe, nie leer',()=>{
  assert.deepEqual([b('ERROR','Etwas ganz Neues').stufe,b('WARNING','Etwas Neues').stufe,b('INFO','x').stufe],['fehler','warnung','info']);
  assert.ok(b('ERROR','Etwas ganz Neues').erklaerung.length>10);
  // Ausweichweg-Regel gilt nur für Warnungen: ein Fehler mit „nicht möglich“ bleibt rot
  assert.equal(b('ERROR','Umsetzen nicht möglich').stufe,'fehler');
});
test('Jede Regel hat Muster, Schwere, Titel; Schweren nur aus der festen Liste',()=>{
  for (const r of E.REGELN) { assert.ok(r.muster instanceof RegExp); assert.ok(r.titel!==undefined&&r.stufe!==undefined); if (typeof r.stufe==='string') assert.ok(['fehler','warnung','info','ok'].includes(r.stufe)); }
});
test('Ergebnis je Objekt und Lauf-Kopf',()=>{
  assert.deepEqual(E.objektZeile({nr:14,klasse:'klotz',ergebnis:'abgelegt',abweichung_mm:3.2}),{stufe:'ok',name:'14: klotz',text:'abgelegt, 3,2 mm neben dem Plan'});
  assert.equal(E.objektZeile({nr:7,klasse:'klotz',ergebnis:'abgelegt',abweichung_mm:12}).stufe,'warnung');
  const aus=E.objektZeile({nr:9,klasse:'objekt',ergebnis:'ausgelassen',grund:'Ablageplan: nicht greifbar, Nachbar im Weg: 26: objekt'});
  assert.equal(aus.stufe,'warnung');assert.match(aus.tun,/Nachbarn/);
  const lauf={skript:'panda_kamera_hoch',start:'2026-12-09 13:53:47',ende:'2026-12-09 13:56:14',ergebnis:'abbruch',
    fahrten:{anzahl:7,max_mm:5.3},ablageplan:{sekunden:7.9},objekte:[{ergebnis:'abgelegt'},{ergebnis:'abgelegt'},{ergebnis:'abbruch'}],
    meldungen:[{stufe:'ERROR',text:'Abbruch: x nicht erreicht'},{stufe:'WARNING',text:'Kameradienst ausgefallen'},{stufe:'INFO',text:'Fahrten: 7, größte Bahnabweichung 5.3 mm'}]};
  const k=E.laufKopf(lauf,false);
  assert.equal(k.stufe,'fehler');assert.equal(k.wort,'abgebrochen');
  assert.equal(k.text,'Programm (Aufräumen) 13:53–13:56 Uhr · 2 von 3 Teilen abgelegt · 7 Fahrten, größte Bahnabweichung 5,3 mm · Ablageplan 7,9 s');
  assert.deepEqual(E.zaehlen(lauf),{fehler:1,warnung:1});
  assert.equal(E.laufKopf({...lauf,ergebnis:'offen'},true).wort,'läuft');
});

// Lese-Werkzeug (nur im Roboter-Repo vorhanden, nicht in der veröffentlichten PWA)
const WERKZEUG=path.join(__dirname,'../../v2/werkzeuge/pwa_ereignisse.py');
test('pwa_ereignisse.py: Läufe, Objekt-Ergebnisse (Kontrolle kommt verspätet), Traceback',{skip:!fs.existsSync(WERKZEUG)},()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ereig-'));
  const z=(t,st,x)=>`2026-12-09 ${t},100 panda_kamera_hoch ${st}: ${x}`;
  const log=[
    'abgeschnittene Zeile vom Lauf davor',
    z('13:40:00','INFO','===== Start panda_kamera_hoch ====='),
    z('13:40:30','ERROR','Unerwarteter Programmfehler – Programm beendet:'),
    'Traceback (most recent call last):','  File "/x/panda_kamera_hoch.py", line 4723, in ablage_plan_suchen','    a, b = f()','           ^^^','TypeError: cannot unpack non-iterable NoneType object',
    z('13:50:31','INFO','===== Start panda_kamera_hoch ====='),
    z('13:51:32','INFO','Gewählt (in dieser Reihenfolge): 6: kappe, 8: klotz, 12: saugnapf'),
    z('13:51:38','INFO','Ablageplan-Rechenzeit: 5 Auswertungen des Ablagefotos (6.2 s), Stellen prüfen 0.2 s, Rest 0.0 s.'),
    z('13:51:38','WARNING','Ablageplan: nur 3 von 4 Objekt(en) passen auf die Fläche. Nicht: 9: objekt (nicht greifbar, Nachbar im Weg: 26: objekt)'),
    z('13:51:38','INFO','Ablageplan 1. 8: klotz -> x=1 y=2 cm, um +0° gedreht'),
    z('13:51:38','INFO','Ablageplan 2. 6: kappe -> x=1 y=2 cm, um +0° gedreht'),
    z('13:51:38','INFO','Ablageplan 3. 12: saugnapf -> x=1 y=2 cm, um +0° gedreht'),
    z('13:51:40','INFO','===== Objekt 1 von 3: klotz bei x=67.2 y=-4.3 cm ====='),
    z('13:51:59','INFO','Losgelassen: Greifer von 40 auf 60 mm geöffnet.'),
    z('13:52:01','INFO','===== Objekt 2 von 3: kappe bei x=10.0 y=20.0 cm ====='),
    z('13:52:06','INFO','Ablage-Kontrolle 8: liegt 3 mm neben dem Plan (x -1, y -3 mm), Drehung +29°; Hand stand 2 mm neben der Planstelle.'),
    z('13:52:20','INFO','Losgelassen: Greifer von 40 auf 60 mm geöffnet.'),
    z('13:52:29','WARNING','Ablage-Kontrolle 6: liegt 12 mm neben dem Plan (x -3, y -5 mm), Drehung +1°; Hand stand 2 mm neben der Planstelle.'),
    z('13:52:40','INFO','===== Objekt 3 von 3: saugnapf bei x=5.0 y=30.0 cm ====='),
    z('13:53:04','ERROR','Objekt 3 abgebrochen: Griff nicht sicher: Finger bei 48.0 mm, erwartet 31.5 mm (±10 mm) – Teil nicht sauber gefasst (F12).'),
    z('13:53:13','INFO','Fahrten: 10, größte Bahnabweichung 6.8 mm, im Mittel 4.2 mm; gesenkte Geschwindigkeiten: keine'),
    z('13:53:13','INFO','Greifer jetzt bei [0.1 0.2 0.3] m.'),
    z('13:53:15','INFO','Bericht zum Lauf 20261209_135031 entsteht (wartet bis 90 s auf GPT): Daten/berichte/lauf_20261209_135031.html'),
  ].join('\n')+'\n';
  fs.writeFileSync(path.join(dir,'panda.log'),log);
  fs.writeFileSync(path.join(dir,'k.jsonl'),JSON.stringify({lauf:'20261209_135031',nr:8,gefunden:true,abstand_mm:3.2,drehung_grad:29.1})+'\n{kaputt\n');
  const aus=JSON.parse(execFileSync('python3',[WERKZEUG,'--log',path.join(dir,'panda.log'),'--kontrolle',path.join(dir,'k.jsonl')],{encoding:'utf8'}));
  fs.rmSync(dir,{recursive:true});
  assert.equal(aus.laeufe.length,2);
  const [neu,alt]=aus.laeufe;
  assert.equal(alt.ergebnis,'fehler');
  assert.match(alt.meldungen.find(m=>m.zusatz).zusatz,/^TypeError: cannot unpack non-iterable NoneType object – panda_kamera_hoch\.py, Zeile 4723 \(ablage_plan_suchen\)$/);
  assert.equal(neu.id,'20261209_135031');assert.equal(neu.ergebnis,'offen');
  assert.deepEqual(neu.fahrten,{anzahl:10,max_mm:6.8,mittel_mm:4.2,text:'Fahrten: 10, größte Bahnabweichung 6.8 mm, im Mittel 4.2 mm; gesenkte Geschwindigkeiten: keine'});
  assert.equal(neu.ablageplan.sekunden,6.4);
  const o=Object.fromEntries(neu.objekte.map(x=>[x.nr,x]));
  assert.equal(o[8].ergebnis,'abgelegt');assert.equal(o[8].abweichung_mm,3.2);     // aus ablage_kontrolle.jsonl (genauer)
  assert.equal(o[6].ergebnis,'abgelegt');assert.equal(o[6].abweichung_mm,12);      // Kontrolle kam erst beim nächsten Objekt
  assert.equal(o[12].ergebnis,'ausgelassen');assert.match(o[12].grund,/^Griff nicht sicher: .*gefasst$/);
  assert.equal(o[9].ergebnis,'ausgelassen');assert.match(o[9].grund,/Nachbar im Weg/);
  // nur wichtige INFO-Zeilen, alle Warnungen/Fehler
  assert.ok(!neu.meldungen.some(m=>/Greifer jetzt|Losgelassen/.test(m.text)));
  assert.equal(neu.meldungen.filter(m=>m.stufe!=='INFO').length,3);
});
