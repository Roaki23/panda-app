const {test}=require('node:test');
const assert=require('node:assert/strict');
const {berechnen,rechteck}=require('../statistik.js');
const {bereichPruefen}=require('../agent/out/auswertung.js');
const lauf=(id, objekte, extra={})=>({id,start:'2026-12-04T10:00:00Z',ende:'2026-12-04T10:01:00Z',status:'beendet',dry_run:false,objekte,fehler:[],...extra});
const teil=(abgelegt,name='becher')=>({name,status:'beendet',abgelegt});
test('Ablagequote zählt Objekte; spätere Fahrfehler löschen keine bestätigte Ablage',()=>{
  const s=berechnen({laeufe:[lauf('a',[teil(true)]),lauf('b',[teil(true),teil(false)],{status:'abgebrochen',fehler:[{art:'MotionFault',meldung:'Reflex',objekt:'becher'}]})]});
  assert.equal(s.rate,2/3);assert.equal(s.abbrueche,1);assert.equal(s.erfolgreich,1);assert.equal(s.fehler[0].anzahl,1);
});
test('Testläufe und Anfahren beeinflussen echte Erfolgsquote nicht',()=>{
  const daten={laeufe:[lauf('a',[teil(false)]),lauf('b',[teil(true)],{dry_run:true}),lauf('c',[teil(true)],{nur_anfahren:true})]};
  assert.equal(berechnen(daten).rate,0);assert.equal(berechnen(daten,'test').laeufe.length,2);
});
test('Fehlende Enden und offene Objektversuche bleiben ungeklärt',()=>{
  const s=berechnen({laeufe:[lauf('a',[{name:'teil',status:'offen',abgelegt:false}],{ende:null,status:'offen'})]});
  assert.equal(s.offen,1);assert.equal(s.rate,null);assert.equal(s.versuche,0);
});
test('Historische Abbrüche liefern keine erfundene Erfolgsquote und werden nicht doppelt gezählt',()=>{
  const d={laeufe:[lauf('a',[])],alteAbbrueche:[{zeit:'2026-12-01',dry_run:false},{zeit:'2026-12-04T10:00:30Z',dry_run:false}]};
  assert.equal(berechnen(d).historische.length,1);assert.equal(berechnen(d).rate,null);
});
test('Zeitraumfilter und leere Statistik',()=>{
  assert.equal(berechnen({laeufe:[lauf('a',[teil(true)])]},'echt','7',Date.parse('2026-12-20')).laeufe.length,0);
  assert.equal(berechnen({}).rate,null);
});
test('Ziehen funktioniert in beide Richtungen; Agent lehnt ungültige Bereiche ab',()=>{
  assert.deepEqual(rechteck([.8,.7],[.2,.1]),[.2,.1,.8,.7]);
  assert.deepEqual(bereichPruefen([.2,.1,.8,.7]),[.2,.1,.8,.7]);
  for(const p of [[0,0,NaN,1],[0,0,2,1],[.5,.5,.5,.5],['0',0,1,1],null]) assert.throws(()=>bereichPruefen(p));
});
