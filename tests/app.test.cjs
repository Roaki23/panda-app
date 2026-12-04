const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

// DOM-Dummy für Funktionsprüfungen, kein Ersatz für einen visuellen Browsertest.
function umgebung() {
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
  const ctx=vm.createContext({document:{getElementById:id=>ids.get(id),createElement:tag=>new Element(tag),querySelectorAll:()=>[],hidden:false},navigator:{},
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},setInterval(){},setTimeout(){return 1;},clearTimeout(){},
    AbortController,TextDecoder,TextEncoder,URL,Blob,atob,btoa,console,
    fetch:async(...a)=>{appels.push(a);throw new Error('simulierter Verbindungsabbruch');},PandaStatistik:require('../statistik.js')});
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
