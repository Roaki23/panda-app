// Reine Auswertung: keine Hardware, keine Änderungen an den Quelldaten.
export function auswerten(laeufe: any[], alt: any[] = [], unlesbar = 0) {
  return { version: 1, zeit: new Date().toISOString(), laeufe, alteAbbrueche: alt, unlesbar };
}

export function bereichPruefen(wert: unknown): number[] {
  if (!Array.isArray(wert) || wert.length !== 4 || !wert.every(n => typeof n === 'number' && Number.isFinite(n))) {
    throw new Error('Ungültiger Ablagebereich');
  }
  const [x0, y0, x1, y1] = wert;
  if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1 || x1 - x0 < .01 || y1 - y0 < .01) {
    throw new Error('Ablagebereich liegt außerhalb des Bildes oder ist zu klein');
  }
  return wert;
}
