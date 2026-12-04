/* Reine Statistikfunktionen, gemeinsam im Browser und in Offline-Tests verwendet. */
(function (root) {
  function berechnen(daten, modus = 'echt', tage = 'alle', jetzt = Date.now()) {
    const ab = tage === 'alle' ? -Infinity : jetzt - Number(tage) * 86400000;
    const alle = Array.isArray(daten.laeufe) ? daten.laeufe : [];
    const laeufe = alle.filter(l => Date.parse(l.start) >= ab &&
      (modus === 'test' ? l.dry_run === true || l.nur_anfahren === true : l.dry_run === false && l.nur_anfahren !== true))
      .sort((a,b) => Date.parse(b.start) - Date.parse(a.start));
    const objekte = new Map(), fehler = new Map();
    let versuche = 0, abgelegt = 0, uebersprungen = 0, erfolgreich = 0;
    for (const l of laeufe) {
      const teile = l.objekte || [];
      for (const o of teile) {
        const name = o.name || 'unbekannt';
        if (!objekte.has(name)) objekte.set(name, {name, versuche:0, abgelegt:0, offen:0});
        const z = objekte.get(name);
        if (o.status !== 'beendet') { z.offen++; continue; }
        versuche++; z.versuche++;
        if (o.abgelegt === true) { abgelegt++; z.abgelegt++; }
      }
      if (l.status === 'beendet' && teile.length && teile.every(o => o.status === 'beendet' && o.abgelegt === true) && !(l.fehler || []).length) erfolgreich++;
      for (const f of l.fehler || []) {
        if (f.uebersprungen) uebersprungen++;
        const art = f.art || 'Unbekannter Fehler';
        if (!fehler.has(art)) fehler.set(art, {art, anzahl:0, objekte:new Set(), meldungen:new Set()});
        const z = fehler.get(art); z.anzahl++;
        if (f.objekt) z.objekte.add(f.objekt);
        if (f.meldung) z.meldungen.add(f.meldung);
      }
    }
    const anfang = Math.min(...alle.map(l => Date.parse(l.start)).filter(Number.isFinite));
    const historische = (daten.alteAbbrueche || []).filter(e => Date.parse(e.zeit) < anfang && Date.parse(e.zeit) >= ab &&
      (modus === 'test' ? e.dry_run === true : e.dry_run === false));
    return {laeufe, versuche, abgelegt, uebersprungen, erfolgreich, rate:versuche ? abgelegt/versuche : null,
      abbrueche:laeufe.filter(l => l.status === 'abgebrochen').length,
      offen:laeufe.filter(l => !l.ende || l.status === 'offen').length,
      objekte:[...objekte.values()].sort((a,b) => b.versuche-a.versuche),
      fehler:[...fehler.values()].map(f => ({...f, objekte:[...f.objekte], meldungen:[...f.meldungen]})).sort((a,b) => b.anzahl-a.anzahl),
      historische};
  }
  function rechteck(a, b) { return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])]; }
  const api = {berechnen, rechteck};
  if (typeof module !== 'undefined') module.exports = api;
  else root.PandaStatistik = api;
})(globalThis);
