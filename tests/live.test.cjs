const {test}=require('node:test');
const assert=require('node:assert/strict');
const {zerleger,warteZeit,stromAdresse,aufImgWechseln}=require('../live.js');

const jpg=(n,fuell)=>Uint8Array.from([0xFF,0xD8,0xFF,0xE0,...Array(n).fill(fuell),0xFF,0xD9]);
const teil=(b,mitLaenge=true)=>Buffer.concat([Buffer.from('--bild\r\nContent-Type: image/jpeg\r\n'+(mitLaenge?'Content-Length: '+b.length+'\r\n':'')+'\r\n'),Buffer.from(b),Buffer.from('\r\n')]);

test('MJPEG-Strom: Bilder werden auch über Stückgrenzen hinweg vollständig erkannt',()=>{
  const a=jpg(50,1),b=jpg(70,0xFF),c=jpg(3,0xD9);   // b und c enthalten FF D9 mitten im Bild: Content-Length zählt
  const strom=Buffer.concat([teil(a),teil(b),teil(c)]);
  for (const groesse of [1,7,64,strom.length]) {
    const bilder=[];const f=zerleger(x=>bilder.push(Buffer.from(x)));
    for (let i=0;i<strom.length;i+=groesse) f(Uint8Array.from(strom.subarray(i,i+groesse)));
    assert.equal(bilder.length,3,'Stückgröße '+groesse);
    assert.deepEqual(bilder.map(x=>x.length),[a.length,b.length,c.length]);
    assert.ok(bilder[1].equals(Buffer.from(b)));
  }
});
test('Ohne Content-Length endet ein Bild am JPEG-Ende; unvollständiges Bild wartet',()=>{
  const bilder=[];const f=zerleger(x=>bilder.push(x));
  const s=Buffer.concat([teil(jpg(10,1),false),teil(jpg(12,2),false)]);
  f(Uint8Array.from(s.subarray(0,s.length-5)));assert.equal(bilder.length,1);
  f(Uint8Array.from(s.subarray(s.length-5)));assert.equal(bilder.length,2);assert.equal(bilder[1].length,18);
});
test('Neuverbinden: Pause wächst, höchstens 5 s',()=>{
  assert.equal(warteZeit(0),500);assert.equal(warteZeit(1),1000);assert.equal(warteZeit(10),5000);
});
test('Stromlesen fragt den Strom ohne multipart an (roh=1), Schlüssel kodiert',()=>{
  assert.equal(stromAdresse('https://a.trycloudflare.com','a b&c'),'https://a.trycloudflare.com/stream?key=a%20b%26c&roh=1');
});
test('Wechsel auf <img> nur, wenn per fetch nie ein Bild kam (z. B. Safari mit altem Agent)',()=>{
  assert.equal(aufImgWechseln({fehlversuche:2,dekodierFehler:0,bildGezeigt:false}),false);
  assert.equal(aufImgWechseln({fehlversuche:3,dekodierFehler:0,bildGezeigt:false}),true);
  assert.equal(aufImgWechseln({fehlversuche:0,dekodierFehler:5,bildGezeigt:false}),true);
  assert.equal(aufImgWechseln({fehlversuche:9,dekodierFehler:9,bildGezeigt:true}),false);   // Abriss am Laptop: weiter neu verbinden
});
test('Roher Strom (application/octet-stream) wird genauso zerlegt wie multipart',()=>{
  const a=jpg(40,7);const bilder=[];const f=zerleger(x=>bilder.push(x));
  f(Uint8Array.from(Buffer.concat([teil(a),teil(a)])));assert.equal(bilder.length,2);assert.equal(bilder[0].length,a.length);
});
