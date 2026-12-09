const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

// DOM-Dummy für Funktionsprüfungen, kein Ersatz für einen visuellen Browsertest.
function umgebung(extra={}) {
  class Element {
    constructor(tag='div'){this.tagName=tag;this.children=[];this.style={};this.value='';this.textContent='';this.classList={toggle(){}};this.open=false;}
    append(...e){this.children.push(...e);} appendChild(e){this.append(e);return e;}
    replaceChildren(...e){this.children=e;} setAttribute(k,v){this[k]=v;}
    removeAttribute(k){delete this[k];} addEventListener(){} showModal(){this.open=true;} close(){this.open=false;}
    querySelectorAll(tag){return this.children.flatMap(e=>[...(e.tagName===tag?[e]:[]),...e.querySelectorAll(tag)]);}
  }
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const ids=new Map([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  ids.get('zeitraum').value='alle';ids.get('statistik-modus').value='echt';
  const storage=new Map();const appels=[];
  const ctx=vm.createContext({document:{getElementById:id=>ids.get(id),createElement:tag=>new Element(tag),querySelectorAll:()=>[],addEventListener(){},hidden:false},navigator:{},
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},setInterval(){},setTimeout(){return 1;},clearTimeout(){},
    AbortController,TextDecoder,TextEncoder,URL,Blob,atob,btoa,console,
    fetch:async(...a)=>{appels.push(a);throw new Error('simulierter Verbindungsabbruch');},PandaStatistik:require('../statistik.js'),...extra});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../app.js'),'utf8'),ctx);
  return {ctx,ids,storage,appels};
}
test('Oberfläche startet ohne Zugangsdaten und ohne Netzaufruf',()=>{
  const {ids,appels}=umgebung();assert.equal(ids.get('status-text').textContent,'Bitte Einstellungen öffnen');assert.equal(appels.length,0);
});
test('Verlorene direkte Antwort löst keinen zweiten Befehl über GitHub aus',async()=>{
  const {ctx,storage,appels}=umgebung();storage.set('panda-cfg',JSON.stringify({owner:'offline',repo:'test',token:'nur-test'}));
  vm.runInContext("direkt={url:'https://test.invalid',key:'test'};direktOk=true",ctx);
  await assert.rejects(vm.runInContext("befehl('start',{})",ctx),/nicht erneut gesendet/);
  assert.equal(appels.length,1);assert.match(appels[0][0],/\/befehl\?/);
});
test('Objektnamen werden als Text gerendert; Prozent null und null sind verschieden',()=>{
  const {ctx,ids}=umgebung();vm.runInContext("renderObjects([{name:'<script>test</script>',konfidenz:0,quelle:'yolo'},{name:'becher',konfidenz:null,quelle:'gpt'}])",ctx);
  const rows=ids.get('erkennung-liste').children;assert.equal(rows[0].children[0].textContent,'<script>test</script>');
  assert.equal(rows[0].children[3].textContent,'0%');assert.equal(rows[1].children[3].textContent,'—');
});
test('Individuelle Ablage ohne gezogenen Bereich sendet keine Auswahl',async()=>{
  const {ctx,appels,ids}=umgebung();vm.runInContext("fernId='frage-test';ablageModus='individuell'",ctx);
  await vm.runInContext("fernAntwort('ok',[1])",ctx);assert.equal(appels.length,0);assert.match(ids.get('fern-status').textContent,/Ablagebereich/);
});
// Punkt „Bericht schließt die Auswahl“: Eine Frage aus der Direktverbindung darf der (nachhinkende)
// GitHub-Stand nicht schließen oder durch eine alte Frage ersetzen.
const frage=(id,zeit)=>({id,art:'auswahl',zeit,objekte:[{nr:1,klasse:'block',erreichbar:true},{nr:2,klasse:'maus',erreichbar:true}],vorwahl:[]});
test('Alter GitHub-Stand schließt eine direkt erhaltene Auswahl nicht',()=>{
  const {ctx,ids}=umgebung();ctx.f1=frage('neu',2);ctx.f0=frage('alt',1);
  vm.runInContext("frageAnwenden(f1,'direkt');direktOk=false;direktWeg=Date.now()",ctx);
  assert.equal(ids.get('fern').open,true);
  vm.runInContext("frageAnwenden({id:null},'github');frageAnwenden(f0,'github')",ctx);
  assert.equal(ids.get('fern').open,true);assert.equal(vm.runInContext('fernId',ctx),'neu');
  // Direktverbindung länger weg: dann gilt GitHub
  vm.runInContext("direktWeg=Date.now()-120000;frageAnwenden({id:null},'github')",ctx);
  assert.equal(ids.get('fern').open,false);
});
test('Programm zieht die Frage zurück (direkt): Fenster schließt; erneut gezeigt behält die Wahl',()=>{
  const {ctx,ids}=umgebung();ctx.f1=frage('x',1);
  vm.runInContext("frageAnwenden(f1,'direkt')",ctx);
  // Nummer 2 antippen (über die Liste im Fenster)
  const liste=ids.get('fern-inhalt').children.find(e=>e.className==='liste');
  liste.children[1].onclick();
  assert.deepEqual([...vm.runInContext('fernWahl',ctx)],[2]);
  vm.runInContext("frageAnwenden(null,'direkt')",ctx);assert.equal(ids.get('fern').open,false);
  vm.runInContext("frageAnwenden(f1,'direkt')",ctx);assert.equal(ids.get('fern').open,true);
  assert.deepEqual([...vm.runInContext('fernWahl',ctx)],[2]);
});
test('Beantwortete Frage erscheint durch eine veraltete Kopie nicht noch einmal',()=>{
  const {ctx,ids}=umgebung();ctx.f1=frage('y',1);
  vm.runInContext("frageAnwenden(f1,'github');fernErledigt.add('y');fernDlg.close();frageAnwenden(null,'direkt');frageAnwenden(f1,'github')",ctx);
  assert.equal(ids.get('fern').open,false);
});
test('Lernstand-Fenster zeichnet echte Kennzahlen als Text',()=>{
  const {ctx,ids}=umgebung();
  ctx.d={zeit:'2026-12-09T13:30:00+0100',datenbank:{bilder:{gesamt:187,vollstaendig:58},objekte:{gesamt:1050,label:772,umriss:985,label_umriss:760,geprueft:694,offen:238,verworfen:40,label_quelle:{gpt_auto:694}},
    anfragen:{gesamt:512,offen:0,laeuft:0,fertig:503,fehler:9,dauer_mittel_s:4.3},klassen:{gesamt:33,ohne_beispiel:1,beispiele:[{name:'<b>block</b>',objekte:101},{name:'kunststoff',objekte:0}]},
    gattungen:{fest:33,vorschlag:23,nennungen_fest:230,nennungen_vorschlag:33,top_fest:[{name:'block',nennungen:39,namen:10}],top_vorschlag:[]}},
    erkennung:{laeufe_gesamt:2,laeufe:[{lauf:'20261209_120821',modell:'yolo11x.pt',objekte:22,yolo:0,gpt:22,ohne_gpt:0,gewaehlt:3,gpt_fertig:22,yolo_gpt_einig:0,anteil_yolo:0},
      {lauf:'20261209_131910',modell:'eigen_seg.pt',objekte:29,yolo:4,gpt:25,ohne_gpt:0,gewaehlt:7,gpt_fertig:25,yolo_gpt_einig:4,anteil_yolo:0.1379}],
      modelle:[{modell:'yolo11x.pt',laeufe:1,objekte:22,yolo:0,anteil_yolo:0},{modell:'eigen_seg.pt',laeufe:1,objekte:29,yolo:4,anteil_yolo:0.1379}]},
    ablage:{eintraege:22,gefunden:20,abstand_mm:{n:20,mittel:8.2,median:5.1,max:24.8},bis_5mm:0.5,bis_10mm:0.75,hand_mm:{n:22,mittel:2.2,max:3.5},drehung_grad:{median:5.5},je_lauf:[],
      letzte:[{zeit:'2026-12-09 13:22:00',nr:3,klasse:'block',gefunden:true,abstand_mm:4.1,dx_mm:1,dy_mm:-4,drehung_grad:2,hand_dx_mm:1,hand_dy_mm:2}]},
    greifen:{griffe:{gesamt:64,erfolg:64,verrutscht:0,verloren:0,quote:1,name_quelle:{standard:58}},abbrueche:{gesamt:43,uebersprungen:14,lauf_beendet:29,arten:[{art:'MotionFault',anzahl:11}],letzte:[]}}};
  vm.runInContext('lernstandMalen(d)',ctx);
  const texte=[];const sammeln=e=>{if(e.textContent)texte.push(e.textContent);(e.children||[]).forEach(sammeln);};sammeln(ids.get('lern-inhalt'));
  const alles=texte.join('|');
  assert.match(alles,/YOLO sicher \(letzter Lauf\)\|14 %/);
  assert.match(alles,/Ablage genau \(≤ 5 mm\)\|50 %/);
  assert.match(alles,/64 \/ 64/);
  assert.ok(texte.includes('<b>block</b>'),'Namen bleiben Text, kein HTML');
});
// Safari/WebKit bricht fetch() bei multipart ab: dann nach wenigen Versuchen <img> statt Canvas
test('Live-Bild: Stromlesen scheitert immer -> Wechsel auf <img>, neue Tunneladresse versucht es erneut',async()=>{
  const abrufe=[];
  const {ctx,ids}=umgebung({PandaLive:require('../live.js'),ReadableStream:class{},Response:class{get body(){return null;}},
    createImageBitmap:async()=>{throw new Error('x');},
    fetch:async(u)=>{abrufe.push(String(u));throw new TypeError('Load cancelled');}});
  assert.equal(vm.runInContext('stromSelbst',ctx),true);
  vm.runInContext("setCamera({url:'https://t.invalid',key:'k'},true)",ctx);
  for (let i=0;i<4;i++) { await new Promise(r=>setImmediate(r)); if (vm.runInContext('stromSelbst',ctx)) await vm.runInContext('liveStarten()',ctx); }
  assert.ok(abrufe.length>=3 && abrufe.every(u=>/\/stream\?key=k&roh=1&t=/.test(u)),abrufe.join(' '));
  assert.equal(vm.runInContext('stromSelbst',ctx),false);
  assert.match(ids.get('cam-img').src,/^https:\/\/t\.invalid\/stream\?key=k&t=/);
  assert.doesNotMatch(ids.get('cam-img').src,/roh=1/);
  vm.runInContext("setCamera({url:'https://neu.invalid',key:'k'},true)",ctx);
  assert.equal(vm.runInContext('stromSelbst',ctx),true);
  assert.equal(ids.get('cam-img').src,undefined);
});
