import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import * as http from 'http';
import * as crypto from 'crypto';
import { spawn, execFile, ChildProcess } from 'child_process';
import { auswerten, bereichPruefen } from './auswertung';

// ===== HIER ANPASSEN =====
const OWNER = 'Roaki23';
const REPO = 'panda-data';

// Robotercode (Clone von Bori1105/panda_realsense)
const PANDA_DIR = path.join(os.homedir(), 'panda-test');
const KAMERA_DIR = path.join(PANDA_DIR, 'RealSense');
const KAMERA_PY = path.join(KAMERA_DIR, 'venv', 'bin', 'python');
const CLOUDFLARED = path.join(os.homedir(), '.local', 'bin', 'cloudflared');
// Austausch mit dem Programm (Version 2, fernsteuerung.py): Fragen, Übersicht, Ablageplan
const FERN_DIR = path.join(os.homedir(), '.cache', 'ki-arm', 'fern');
const PROGRAMM_LOG = path.join(PANDA_DIR, 'v2', 'logs', 'panda.log');

// true: Roboter fährt nicht (--dry-run). Erst auf false setzen, wenn alles getestet ist
// und jemand mit Not-Halt am Roboter steht.
const DRY_RUN = false;
// =========================

const ALLOWED_ACTIONS = ['start', 'erkennen', 'antwort', 'objekt_anlegen', 'aufgabe', 'stopp', 'pose'];
// Knöpfe „Greifer öffnen“, „Home“, „Parken“: kleine Skripte aus v2 (fragen vor dem Fahren in der PWA nach)
const POSEN: Record<string, { skript: string; args: string; name: string }> = {
  greifer: { skript: 'panda_oeffnen_home.py', args: '--nur-greifer', name: 'Greifer öffnen' },
  home: { skript: 'panda_home.py', args: '', name: 'Home-Position' },
  park: { skript: 'panda_park.py', args: '', name: 'Parken' },
};
const ROBOTER_SKRIPTE = ['panda_kamera_hoch.py', 'objekt_einlernen.py', ...new Set(Object.values(POSEN).map((p) => p.skript))];
const POLL_MS = 10_000;              // Befehle alle 10 s abfragen
const POLL_FRAGE_MS = 3_000;         // ... alle 3 s, solange das Programm auf eine Antwort wartet
const FRAGE_MS = 1_500;              // so oft nach neuen Fragen des Programms sehen
const HEARTBEAT_MS = 60_000;         // Lebenszeichen alle 60 s
const MAX_COMMAND_AGE_MS = 180_000;  // ältere Befehle werden nicht mehr ausgeführt
const KAMERA_PORT = 8765;            // Live-Bild des Kameradienstes (nur localhost)
const PROXY_PORT = 8766;             // geschützter Zugang für den Tunnel
const START_SPERRE_MS = 120_000;     // so lange nach "Start" keine eigene Kamera öffnen
const NACH_PROGRAMM_MS = 15_000;     // Pause nach Programmende, bis die Kamera frei ist
const OBJEKT_RE = /^[A-Za-z0-9_ äöüÄÖÜß-]{1,40}$/;

const API = `https://api.github.com/repos/${OWNER}/${REPO}/contents`;
const KAMERA_KEY = crypto.randomBytes(16).toString('hex');

let token: string | undefined;
let terminal: vscode.Terminal | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let frageTimer: ReturnType<typeof setInterval> | undefined;
let started = false;
let busy = false;
let lastBeat = 0;
let lastObjectsJson = '';
const processed = new Set<string>();
let out: vscode.OutputChannel;
let statusItem: vscode.StatusBarItem;

// Kamera, Tunnel, Programm
let vorschau: ChildProcess | null = null;
let vorschauLetzterStart = 0;
let antwortWarter: ((zeile: string) => void) | null = null;
let tunnel: ChildProcess | null = null;
let tunnelUrl: string | null = null;
let tunnelLetzterStart = 0;
let proxy: http.Server | null = null;
let sperreBis = 0;
let programmLief = false;
let letzterLauf: { zeit: string; meldung: string; fehler: boolean } | null = null;
// Seit "Start" auf das Ende des Laufs warten (auch sehr kurze Läufe zwischen zwei Abfragen)
let startZeit = 0;
let startLogMtime = 0;
let beendet = false;
// Fernsteuerung: aktuelle Frage des Programms
let frageId: string | null = null;      // in panda-data gemeldete Frage
let frageBusy = false;

type Init = { method?: string; body?: string; headers?: Record<string, string> };
type Ergebnis = { state: string; message?: string; objects?: any[]; zeit?: string; ausgabe?: string };

function pythonWerkzeug(name: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(KAMERA_PY, [path.join(PANDA_DIR, 'v2', 'werkzeuge', name), ...args],
      { cwd: path.join(PANDA_DIR, 'v2'), timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => err ? reject(new Error(stderr.trim().split('\n').pop() || err.message)) : resolve(stdout));
  });
}

let statistikCache: any = null;
let erkennungCache: any = null;
let erkennungZeit = 0;
let erkennungAuftrag: Promise<any> | null = null;
async function erkennungLesen() {
  if (erkennungCache && Date.now() - erkennungZeit < 5000) return erkennungCache;
  if (!erkennungAuftrag) erkennungAuftrag = pythonWerkzeug('pwa_erkennung.py', []).then(text => {
    erkennungCache = JSON.parse(text); erkennungZeit = Date.now(); return erkennungCache;
  });
  try { return await erkennungAuftrag; } finally { erkennungAuftrag = null; }
}
// Lernstand (Datenbank, Erkennung je Lauf, Ablage-Genauigkeit, Greifen): werkzeuge/pwa_lernstand.py,
// öffnet die Datenbank nur lesend. Kurz zwischenspeichern, damit mehrfaches Öffnen nicht jedes Mal rechnet.
let lernstandCache: any = null;
let lernstandZeit = 0;
let lernstandAuftrag: Promise<any> | null = null;
async function lernstandLesen() {
  if (lernstandCache && Date.now() - lernstandZeit < 10_000) return lernstandCache;
  if (!lernstandAuftrag) lernstandAuftrag = pythonWerkzeug('pwa_lernstand.py', []).then(text => {
    lernstandCache = JSON.parse(text); lernstandZeit = Date.now(); return lernstandCache;
  });
  try { return await lernstandAuftrag; } finally { lernstandAuftrag = null; }
}
// Ereignisse (Fehler, Warnungen, Ergebnis je Objekt, Lauf-Zusammenfassung) aus dem Ende von
// v2/logs/panda.log: werkzeuge/pwa_ereignisse.py (nur lesen, ~50 ms). Die PWA fragt während eines
// Laufs alle 2 s; mehrere Geräte teilen sich ein Ergebnis (höchstens alle 1,5 s neu gelesen).
let ereignisseCache: { stand: string; text: string } | null = null;
let ereignisseZeit = 0;
let ereignisseAuftrag: Promise<{ stand: string; text: string }> | null = null;
async function ereignisseLesen() {
  if (ereignisseCache && Date.now() - ereignisseZeit < 1500) return ereignisseCache;
  if (!ereignisseAuftrag) ereignisseAuftrag = pythonWerkzeug('pwa_ereignisse.py', []).then(text => {
    const daten = JSON.parse(text);
    delete daten.zeit;   // ändert sich bei jedem Aufruf, gehört nicht zum Stand
    const stand = crypto.createHash('sha1').update(JSON.stringify(daten)).digest('hex').slice(0, 16);
    ereignisseCache = { stand, text: JSON.stringify({ ...daten, stand, zeit: new Date().toISOString() }) };
    ereignisseZeit = Date.now();
    return ereignisseCache;
  });
  try { return await ereignisseAuftrag; } finally { ereignisseAuftrag = null; }
}
let statistikZeit = 0;
let statistikAuftrag: Promise<any> | null = null;
async function statistikLesen() {
  if (statistikCache && Date.now() - statistikZeit < 5000) return statistikCache;
  if (statistikAuftrag) return statistikAuftrag;
  statistikAuftrag = (async () => {
    const ordner = path.join(PANDA_DIR, 'v2', 'logs', 'laeufe');
    let namen: string[] = [];
    try { namen = await fs.promises.readdir(ordner); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
    const laeufe: any[] = [];
    let unlesbar = 0;
    for (const name of namen.filter(n => /^[a-f0-9]{32}\.json$/.test(n))) {
      try {
        const lauf = JSON.parse(await fs.promises.readFile(path.join(ordner, name), 'utf8'));
        if (!lauf.id || !Array.isArray(lauf.objekte) || !Array.isArray(lauf.fehler)) throw new Error('Format');
        laeufe.push(lauf);
      } catch { unlesbar++; }
    }
    const alt: any[] = [];
    try {
      const text = await fs.promises.readFile(path.join(PANDA_DIR, 'v2', 'logs', 'abbrueche.jsonl'), 'utf8');
      for (const zeile of text.split('\n').filter(Boolean)) {
        try { alt.push(JSON.parse(zeile)); } catch { unlesbar++; }
      }
    } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
    statistikCache = auswerten(laeufe, alt, unlesbar);
    statistikZeit = Date.now();
    return statistikCache;
  })();
  try { return await statistikAuftrag; } finally { statistikAuftrag = null; }
}

function log(msg: string) {
  out.appendLine(`${new Date().toISOString()}  ${msg}`);
}

function setStatus(text: string) {
  statusItem.text = `Panda: ${text}`;
}

function toB64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

// ---------- GitHub ----------

function gh(p: string, init: Init = {}) {
  return fetch(`${API}/${p}`, {
    method: init.method,
    body: init.body,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'panda-agent',
      ...(init.headers ?? {}),
    },
  });
}

async function getFile(p: string): Promise<{ sha: string; text: string } | null> {
  const r = await gh(p);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub ${r.status} bei ${p}`);
  const d: any = await r.json();
  return { sha: d.sha, text: Buffer.from(d.content, 'base64').toString('utf8') };
}

// Schreibvorgänge nacheinander: zwei gleichzeitige Commits lehnt GitHub mit 409 ab
let schreibKette: Promise<unknown> = Promise.resolve();

function putFile(p: string, text: string, message: string): Promise<void> {
  const lauf = schreibKette.then(async () => {
    try {
      await putFileEinmal(p, text, message);
    } catch (e) {
      if (!String(e).includes('GitHub 409')) throw e;
      await warte(1000);
      await putFileEinmal(p, text, message);   // einmal mit neuem Stand wiederholen
    }
  });
  schreibKette = lauf.catch(() => undefined);
  return lauf;
}

async function putFileEinmal(p: string, text: string, message: string) {
  const existing = await getFile(p);
  const r = await gh(p, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message,
      content: toB64(text),
      ...(existing ? { sha: existing.sha } : {}),
    }),
  });
  if (!r.ok) throw new Error(`GitHub ${r.status} beim Schreiben von ${p}`);
}

async function listDir(p: string): Promise<string[]> {
  const r = await gh(p);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`GitHub ${r.status} bei ${p}`);
  const d: any = await r.json();
  return Array.isArray(d) ? d.map((f: any) => f.name as string) : [];
}

// Legt results/ID.json nur an, wenn es noch nicht existiert (ohne sha).
// Existiert die Datei schon, lehnt GitHub ab. So führt nie ein zweiter Agent denselben Befehl aus.
async function claim(id: string): Promise<boolean> {
  const r = await gh(`results/${id}.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: `claim ${id}`,
      content: toB64(JSON.stringify({ state: 'running', claimedAt: new Date().toISOString() })),
    }),
  });
  return r.ok;
}

// ---------- Hilfen ----------

function warte(ms: number) {
  return new Promise((res) => setTimeout(res, ms));
}

function programmLaeuft(): Promise<boolean> {
  return new Promise((res) => {
    const namen = ROBOTER_SKRIPTE.map((s) => s.replace('.py', '')).join('|');
    execFile('pgrep', ['-f', `python.* (${namen})\\.py`], (err) => res(!err));
  });
}

// ---------- Kamera-Vorschau (Kameradienst allein, solange kein Programm läuft) ----------

function vorschauStarten() {
  if (vorschau || beendet) return;
  // nach Fehlern nicht ständig neu, aber auch nicht eine Minute ohne Live-Bild (z. B. Kamera nach
  // Programmende noch kurz belegt)
  if (Date.now() - vorschauLetzterStart < 20_000) return;
  if (!fs.existsSync(KAMERA_PY)) {
    log(`Kamera: ${KAMERA_PY} fehlt`);
    vorschauLetzterStart = Date.now();
    return;
  }
  vorschauLetzterStart = Date.now();
  log('Kamera: Kameradienst wird gestartet');
  const p = spawn(KAMERA_PY, ['kamera_dienst.py', '--ohne-fenster', '--port', String(KAMERA_PORT)], {
    cwd: KAMERA_DIR,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  vorschau = p;
  let rest = '';
  let letzteZeile = '';
  p.stdout?.on('data', (d: Buffer) => {
    rest += d.toString('utf8');
    let i: number;
    while ((i = rest.indexOf('\n')) >= 0) {
      const zeile = rest.slice(0, i).trim();
      rest = rest.slice(i + 1);
      if (zeile && !zeile.startsWith('@@')) letzteZeile = zeile;
      if (zeile.startsWith('@@ANTWORT') && antwortWarter) {
        const w = antwortWarter;
        antwortWarter = null;
        w(zeile);
      }
    }
  });
  let fehler = '';
  p.stderr?.on('data', (d: Buffer) => {
    fehler = (fehler + d.toString('utf8')).slice(-500);
  });
  p.on('exit', (code) => {
    if (vorschau === p) vorschau = null;
    if (antwortWarter) {
      const w = antwortWarter;
      antwortWarter = null;
      w('');
    }
    log(`Kamera: Kameradienst beendet (Code ${code})${code ? ': ' + (fehler.trim().split('\n').pop() || letzteZeile) : ''}`);
  });
}

async function vorschauStoppen() {
  const p = vorschau;
  if (!p) return;
  log('Kamera: Kameradienst wird beendet (Kamera für das Programm freigeben)');
  const zu = new Promise<void>((res) => p.once('exit', () => res()));
  try {
    p.stdin?.write(JSON.stringify({ befehl: 'ende' }) + '\n');
  } catch {
    /* egal */
  }
  const fertig = await Promise.race([zu.then(() => true), warte(5000).then(() => false)]);
  if (!fertig) {
    p.kill('SIGTERM');
    const weg = await Promise.race([zu.then(() => true), warte(3000).then(() => false)]);
    if (!weg) p.kill('SIGKILL');
  }
  vorschau = null;
  await warte(1000); // USB-Kamera kurz zur Ruhe kommen lassen
}

function vorschauAuftrag(auftrag: object, timeoutMs: number): Promise<any> {
  return new Promise((res, rej) => {
    if (!vorschau || antwortWarter) return rej(new Error('Kamera nicht bereit'));
    const t = setTimeout(() => {
      antwortWarter = null;
      rej(new Error('Kamera antwortet nicht'));
    }, timeoutMs);
    antwortWarter = (zeile) => {
      clearTimeout(t);
      if (!zeile) return rej(new Error('Kameradienst wurde beendet'));
      try {
        res(JSON.parse(zeile.replace('@@ANTWORT', '').trim()));
      } catch {
        rej(new Error('Antwort der Kamera unlesbar'));
      }
    };
    vorschau.stdin?.write(JSON.stringify(auftrag) + '\n');
  });
}

// ---------- Geschützter Zugang zum Live-Bild + Cloudflare-Tunnel ----------

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store',
};

function jsonAntwort(res: http.ServerResponse, code: number, daten: unknown) {
  res.writeHead(code, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(daten));
}

// Zustand für die PWA (direkt über den Tunnel, ohne GitHub)
function zustandDirekt() {
  const frage = frageLesen();
  if (frage) delete frage.bild_b64;
  const z = {
    state: programmLief ? 'Programm läuft' : startZeit ? 'Programm startet …' : 'Bereit',
    programmLaeuft: programmLief || !!startZeit,
    dryRun: DRY_RUN,
    letzterLauf,
    frage,
    objectsZeit: lastObjectsJson ? JSON.parse(lastObjectsJson).zeit : null,
    dashboardVersion: 1,
  };
  // Stand: ändert sich, sobald sich für die PWA etwas ändert (neue Frage, Start/Ende, Meldung)
  const stand = crypto.createHash('sha1').update(JSON.stringify(z)).digest('hex').slice(0, 16);
  return { ...z, stand, zeit: new Date().toISOString() };
}

// Langes Warten: Die PWA schickt ihren Stand mit; die Antwort kommt erst, wenn sich etwas ändert
// (z. B. eine neue Frage), spätestens nach warte Sekunden. So erscheint eine Frage sofort statt
// erst beim nächsten Nachfragen.
async function zustandAbwarten(res: http.ServerResponse, stand: string | null, warteS: number) {
  let z = zustandDirekt();
  const ende = Date.now() + Math.max(0, Math.min(warteS, 25)) * 1000;
  let zu = false;
  res.on('close', () => { zu = true; });
  while (stand && z.stand === stand && Date.now() < ende && !zu) {
    await new Promise((r) => setTimeout(r, 150));
    z = zustandDirekt();
  }
  if (!zu) jsonAntwort(res, 200, z);
}

function bodyLesen(req: http.IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    let daten = '';
    req.on('data', (d: Buffer) => {
      daten += d.toString('utf8');
      if (daten.length > 20_000) {
        rej(new Error('zu groß'));
        req.destroy();
      }
    });
    req.on('end', () => res(daten));
    req.on('error', rej);
  });
}

// Ein Zugang über den Tunnel, geschützt mit KAMERA_KEY:
//   GET  /stream, /bild.jpg    Live-Bild (vom Kameradienst durchgereicht)
//   GET  /zustand              Status, letzte Meldung, offene Frage (?stand=…&warte=20: erst bei Änderung)
//   GET  /frage.jpg            Bild zur offenen Frage (Übersicht, Ablageplan)
//   POST /befehl               {"action": "start" | "erkennen" | "antwort" | "aufgabe", ...} -> Ergebnis
//   GET  /bericht              HTML-Bericht des letzten Laufs (mit Fotos: nur hier, nie über GitHub)
//   GET  /lernstand            Kennzahlen: Wirkt das Lernen? (Datenbank nur lesend, werkzeuge/pwa_lernstand.py)
//   GET  /ereignisse           Fehler, Warnungen, Ergebnis je Objekt der letzten Läufe (?seit=stand: nur bei Änderung)
function proxyStarten() {
  if (proxy) return;
  proxy = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    if (url.searchParams.get('key') !== KAMERA_KEY) {
      res.writeHead(403, CORS);
      res.end();
      return;
    }
    if (url.pathname === '/zustand' && req.method === 'GET') {
      await zustandAbwarten(res, url.searchParams.get('stand'), Number(url.searchParams.get('warte')) || 0);
      return;
    }
    if (url.pathname === '/objekte' && req.method === 'GET') {
      jsonAntwort(res, 200, lastObjectsJson ? JSON.parse(lastObjectsJson) : { objects: [], zeit: null });
      return;
    }
    if (url.pathname === '/erkennung' && req.method === 'GET') {
      try { jsonAntwort(res, 200, await erkennungLesen()); }
      catch { jsonAntwort(res, 500, { message: 'Objektwissen nicht lesbar' }); }
      return;
    }
    if (url.pathname === '/statistik' && req.method === 'GET') {
      try { jsonAntwort(res, 200, await statistikLesen()); }
      catch { jsonAntwort(res, 500, { message: 'Laufprotokolle nicht lesbar' }); }
      return;
    }
    if (url.pathname === '/lernstand' && req.method === 'GET') {
      try { jsonAntwort(res, 200, await lernstandLesen()); }
      catch (e) {
        log(`Lernstand: ${String(e)}`);
        jsonAntwort(res, 500, { message: 'Lernstand nicht lesbar (werkzeuge/pwa_lernstand.py vorhanden? git pull?)' });
      }
      return;
    }
    if (url.pathname === '/ereignisse' && req.method === 'GET') {
      try {
        const e = await ereignisseLesen();
        // seit = Stand, den die PWA schon hat: dann nur „unverändert“ statt der ganzen Liste
        if (url.searchParams.get('seit') === e.stand) jsonAntwort(res, 200, { stand: e.stand, unveraendert: true });
        else {
          res.writeHead(200, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' });
          res.end(e.text);
        }
      } catch (e) {
        log(`Ereignisse: ${String(e)}`);
        jsonAntwort(res, 500, { message: 'Ereignisse nicht lesbar (werkzeuge/pwa_ereignisse.py vorhanden? git pull?)' });
      }
      return;
    }
    if (url.pathname === '/frage.jpg' && req.method === 'GET') {
      try {
        if (frageLesen()?.id !== url.searchParams.get('id')) {
          res.writeHead(409, CORS); res.end(); return;
        }
        const bild = fs.readFileSync(path.join(FERN_DIR, 'anfrage.jpg'));
        res.writeHead(200, { ...CORS, 'Content-Type': 'image/jpeg' });
        res.end(bild);
      } catch {
        res.writeHead(404, CORS);
        res.end();
      }
      return;
    }
    if (url.pathname === '/befehl' && req.method === 'POST') {
      let ergebnis: Ergebnis;
      try {
        const cmd = JSON.parse(await bodyLesen(req));
        ergebnis = await aktionSeriell(cmd);
        log(`Direkt-Befehl ${String(cmd.action)}: ${ergebnis.state}${ergebnis.message ? ' – ' + ergebnis.message : ''}`);
      } catch (e) {
        ergebnis = { state: 'error', message: String(e instanceof Error ? e.message : e) };
      }
      lastBeat = 0; // Status auch auf GitHub bald aktualisieren
      jsonAntwort(res, 200, ergebnis);
      return;
    }
    if (url.pathname === '/bericht' && req.method === 'GET') {
      const r = await berichtErzeugen();
      if (r.ok) {
        res.writeHead(200, { ...CORS, 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(BERICHT_DATEI));
      } else {
        res.writeHead(500, { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(r.ausgabe || 'Bericht konnte nicht erzeugt werden');
      }
      return;
    }
    if (!['/stream', '/bild.jpg'].includes(url.pathname) || req.method !== 'GET') {
      res.writeHead(404, CORS);
      res.end();
      return;
    }
    // roh=1 (PWA liest den Strom per fetch selbst): dieselben Bytes, aber nicht als multipart
    // ausgewiesen. Safari/WebKit (auf dem iPhone jeder Browser) bricht fetch() bei
    // multipart/x-mixed-replace sofort ab – nur <img> darf das dort. Die Bildgrenzen stehen
    // weiterhin im Strom (--bild, Content-Length), live.js zerlegt sie selbst.
    const roh = url.pathname === '/stream' && url.searchParams.get('roh') === '1';
    const up = http.get({ host: '127.0.0.1', port: KAMERA_PORT, path: url.pathname }, (r) => {
      const typ = r.headers['content-type'] ?? 'application/octet-stream';
      res.writeHead(r.statusCode ?? 502, {
        ...CORS,
        'Content-Type': roh && /^multipart\//i.test(typ) ? 'application/octet-stream' : typ,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-cache, no-store',   // Live-Bild nie zwischenspeichern/puffern
        'X-Accel-Buffering': 'no',
      });
      res.socket?.setNoDelay(true);
      r.pipe(res);
      // Kameradienst weg (Programmstart/-ende, Absturz): Verbindung zur PWA sofort beenden, damit
      // sie gleich neu verbindet. Ohne das bleibt sie offen und das Bild steht still.
      const abgerissen = () => { if (!res.writableEnded) res.destroy(); };
      r.on('aborted', abgerissen);
      r.on('error', abgerissen);
    });
    // Kommt vom Kameradienst einige Sekunden nichts (hängt, startet gerade), abbrechen statt ewig
    // warten. Der Strom liefert bis 30 Bilder/s, 8 s ohne ein Byte heißt: eingefroren.
    up.setTimeout(8_000, () => up.destroy(new Error('Kameradienst antwortet nicht')));
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(503, CORS);
      if (!res.writableEnded) res.end();
    });
    // res statt req: 'close' der Anfrage kommt je nach Node-Version schon nach dem Lesen der Anfrage
    res.on('close', () => up.destroy());
  });
  proxy.on('error', (e) => log(`Zugang: ${String(e)}`));
  proxy.listen(PROXY_PORT, '127.0.0.1');
}

function tunnelStarten() {
  if (tunnel || beendet) return;
  if (Date.now() - tunnelLetzterStart < 30_000) return;
  if (!fs.existsSync(CLOUDFLARED)) {
    log(`Tunnel: ${CLOUDFLARED} fehlt`);
    tunnelLetzterStart = Date.now();
    return;
  }
  tunnelLetzterStart = Date.now();
  log('Tunnel: wird gestartet');
  const p = spawn(CLOUDFLARED, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PROXY_PORT}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  tunnel = p;
  let gefunden = '';
  const lesen = (d: Buffer) => {
    const m = d.toString('utf8').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && m[0] !== gefunden) {
      gefunden = m[0];
      const url = m[0];
      log(`Tunnel: Adresse ${url}, wird in 15 s gemeldet`);
      // Erst melden, wenn die Adresse weltweit im DNS steht (sonst merken sich Geräte "unbekannt")
      setTimeout(() => {
        if (tunnel !== p) return;
        tunnelUrl = url;
        log('Tunnel: bereit');
        lastBeat = 0; // neue Adresse sofort melden
      }, 15_000);
    }
  };
  p.stdout?.on('data', lesen);
  p.stderr?.on('data', lesen);
  p.on('exit', (code) => {
    if (tunnel === p) {
      tunnel = null;
      tunnelUrl = null;
      lastBeat = 0;
    }
    log(`Tunnel: beendet (Code ${code})`);
  });
}

function logMtime(): number {
  try {
    return fs.statSync(PROGRAMM_LOG).mtimeMs;
  } catch {
    return 0;
  }
}

// Letzte aussagekräftige Zeile aus dem Programm-Log (Abbruchgrund oder letzte Meldung)
function laufErgebnis(): { zeit: string; meldung: string; fehler: boolean } | null {
  try {
    const fd = fs.openSync(PROGRAMM_LOG, 'r');
    const groesse = fs.fstatSync(fd).size;
    const n = Math.min(groesse, 16_000);
    const puffer = Buffer.alloc(n);
    fs.readSync(fd, puffer, 0, n, groesse - n);
    fs.closeSync(fd);
    const zeilen = puffer.toString('utf8').split('\n').map((z) => z.trim()).filter(Boolean);
    const fehler = [...zeilen].reverse().find((z) => / (ERROR|CRITICAL): /.test(z));
    const zeile = fehler ?? zeilen[zeilen.length - 1];
    if (!zeile) return null;
    const m = zeile.match(/^(\S+ \S+?)(?:,\d+)? \S+ (\w+): (.*)$/);
    return {
      zeit: m ? m[1] : '',
      meldung: (m ? m[3] : zeile).slice(0, 300),
      fehler: !!fehler,
    };
  } catch {
    return null;
  }
}

// ---------- Aktionen ----------

function startBefehl(objekt: string | null): string {
  let optionen: string;
  if (objekt) {
    // Objekt aus der Liste: ein Foto, nur dieses Objekt, kein Auswahlfenster
    optionen = `--ohne-scan --ohne-bild --klassen '${objekt}'`;
  } else if (DRY_RUN) {
    // Testmodus fährt nicht, also kein Suchlauf: sicherstes Objekt aus einem Foto
    optionen = '--ohne-bild';
  } else {
    // Suchlauf; Übersicht, Ablageplan und Bestätigungen kommen in die PWA
    optionen = '';
  }
  if (DRY_RUN) optionen += ' --dry-run';
  return [
    'cd ~/panda-test',
    // neuester Stand von GitHub; ein Branch ohne Gegenstück auf GitHub läuft ohne pull
    'if git rev-parse --abbrev-ref @{u} >/dev/null 2>&1; then git pull --ff-only; ' +
      'else echo "Branch $(git branch --show-current) ist nicht auf GitHub: kein git pull"; fi',
    'cd v2',
    `KI_ARM_FERN=${FERN_DIR} ../bin/python panda_kamera_hoch.py ${optionen.trim()}`,
  ].join(' && ');
}

function runInTerminal(command: string) {
  if (!terminal || terminal.exitStatus !== undefined) {
    terminal = vscode.window.createTerminal('Panda');
  }
  terminal.show(true);
  terminal.sendText(command);
}

// F36: Das Terminal „Panda“ gilt als belegt, bis der gestartete Befehl wirklich zu Ende ist (auch nach
// Strg+C). Sonst landet der nächste Befehl als Eingabe in einem Werkzeug, das gerade auf Enter wartet.
// Jeder Start läuft deshalb als Skript, das seine Prozessnummer hinterlegt.
const TERMINAL_SKRIPT = path.join(FERN_DIR, 'terminal.sh');
const TERMINAL_PID = path.join(FERN_DIR, 'terminal.pid');
const TERMINAL_NAME = path.join(FERN_DIR, 'terminal.name');
const TERMINAL_ANLAUF_MS = 10_000;   // so lange gilt es als belegt, bis das Skript seine Nummer schreibt
let terminalGestartet = 0;

function terminalBelegt(): string | null {
  let name = 'Aufgabe';
  try {
    name = fs.readFileSync(TERMINAL_NAME, 'utf8').trim() || name;
  } catch {
    /* ohne Namen */
  }
  try {
    const pid = Number(fs.readFileSync(TERMINAL_PID, 'utf8').trim());
    // nur unser Skript zählt (eine wiederverwendete Prozessnummer nicht)
    if (pid > 0 && fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(TERMINAL_SKRIPT)) return name;
  } catch {
    /* Prozess weg oder Datei fehlt */
  }
  return Date.now() - terminalGestartet < TERMINAL_ANLAUF_MS ? name : null;
}

function imTerminalStarten(name: string, befehl: string) {
  fs.mkdirSync(FERN_DIR, { recursive: true });
  fs.rmSync(TERMINAL_PID, { force: true });
  fs.writeFileSync(TERMINAL_NAME, name);
  fs.writeFileSync(TERMINAL_SKRIPT,
    `#!/usr/bin/env bash\n# gestartet vom Panda Agent: ${name.replace(/\n/g, ' ')}\n` +
    `echo $$ > '${TERMINAL_PID}'\n${befehl}\n`);
  terminalGestartet = Date.now();
  runInTerminal(`bash '${TERMINAL_SKRIPT}'`);
}

async function aktionStart(cmd: any): Promise<Ergebnis> {
  if (startZeit || await programmLaeuft()) return { state: 'error', message: 'Programm läuft oder startet bereits' };
  const belegt = terminalBelegt();
  if (belegt) return { state: 'error', message: `Terminal „Panda“ ist noch belegt (${belegt}) – erst dort beenden` };
  let objekt: string | null = null;
  if (cmd.objekt !== undefined && cmd.objekt !== null && cmd.objekt !== '') {
    objekt = String(cmd.objekt);
    if (!OBJEKT_RE.test(objekt)) return { state: 'error', message: 'Ungültiger Objektname' };
  }
  sperreBis = Date.now() + START_SPERRE_MS;
  startZeit = Date.now();
  startLogMtime = logMtime();
  letzterLauf = null;
  lastBeat = 0;
  fs.mkdirSync(FERN_DIR, { recursive: true });
  for (const f of ['anfrage.json', 'anfrage.jpg', 'antwort.json']) fs.rmSync(path.join(FERN_DIR, f), { force: true });
  await vorschauStoppen();
  imTerminalStarten(objekt ? `Programm: ${objekt}` : 'Programm (Suchlauf)', startBefehl(objekt));
  return { state: 'done', message: objekt ? `gestartet: ${objekt}` : 'gestartet' };
}

async function aktionPose(cmd: any): Promise<Ergebnis> {
  const pose = POSEN[String(cmd.ziel)];
  if (!pose) return { state: 'error', message: 'Unbekanntes Ziel' };
  if (startZeit || await programmLaeuft()) return { state: 'error', message: 'Es läuft gerade ein Programm – erst nach dem Ende' };
  const belegt = terminalBelegt();
  if (belegt) return { state: 'error', message: `Terminal „Panda“ ist noch belegt (${belegt}) – erst dort beenden` };
  sperreBis = Date.now() + START_SPERRE_MS;
  startZeit = Date.now();
  startLogMtime = logMtime();
  letzterLauf = null;
  lastBeat = 0;
  fs.mkdirSync(FERN_DIR, { recursive: true });
  for (const f of ['anfrage.json', 'anfrage.jpg', 'antwort.json']) fs.rmSync(path.join(FERN_DIR, f), { force: true });
  const optionen = `${pose.args}${DRY_RUN ? ' --dry-run' : ''}`.trim();
  // Fragen (Arbeitsraum frei? Teil fällt herunter?) kommen über KI_ARM_FERN in die PWA
  imTerminalStarten(pose.name, `cd ~/panda-test/v2 && KI_ARM_FERN=${FERN_DIR} ../bin/python ${pose.skript} ${optionen}`.trim());
  log(`${pose.name} aus der PWA gestartet`);
  return { state: 'done', message: `${pose.name}: gestartet – bitte die Frage bestätigen` };
}

async function aktionErkennen(): Promise<Ergebnis> {
  if (await programmLaeuft()) return { state: 'error', message: 'Programm läuft gerade' };
  if (!vorschau) {
    return {
      state: 'error',
      message: startZeit || Date.now() < sperreBis
        ? 'Kamera gerade beim Programm – in ein paar Sekunden nochmal'
        : 'Kamera nicht bereit (RealSense angesteckt?)',
    };
  }
  const antwort = await vorschauAuftrag({ befehl: 'foto', args: ['--conf', '0.4'], leise: true }, 60_000);
  if (antwort.rc !== 0) return { state: 'error', message: 'Erkennung fehlgeschlagen' };
  const daten = JSON.parse(
    fs.readFileSync(path.join(KAMERA_DIR, 'aufnahmen', 'letzte_erkennung.json'), 'utf8')
  );
  const zaehler = new Map<string, { anzahl: number; konfidenz: number }>();
  for (const o of daten.objekte ?? []) {
    if (o.virtuell || o.geplant || o.klasse === 'auf der ablage') continue;
    const k = String(o.klasse);
    if (!OBJEKT_RE.test(k)) continue;
    const e = zaehler.get(k) ?? { anzahl: 0, konfidenz: 0 };
    e.anzahl += 1;
    e.konfidenz = Math.max(e.konfidenz, Number(o.konfidenz) || 0);
    zaehler.set(k, e);
  }
  const objekte = [...zaehler.entries()]
    .map(([name, e]) => ({ name, anzahl: e.anzahl, konfidenz: e.konfidenz }))
    .sort((a, b) => b.konfidenz - a.konfidenz || a.name.localeCompare(b.name));
  let details: any[] = objekte.map(o => ({ ...o, quelle: 'yolo' }));
  try {
    details = JSON.parse(await pythonWerkzeug('pwa_vorschau.py', [path.join(KAMERA_DIR, 'aufnahmen', 'letzte_erkennung.json')]));
  } catch (e) { log(`Objektvorschau fehlt: ${String(e)}`); }
  const zeit = new Date().toISOString();
  const json = JSON.stringify({ objects: details, zeit });
  lastObjectsJson = json;
  // Direkte Antwort wartet nicht auf einen GitHub-Commit.
  void putFile('objects.json', json, 'objects').catch(e => log(`Objekte synchronisieren: ${String(e)}`));
  return { state: 'done', message: `${details.length} Objekt(e) erkannt`, objects: details, zeit };
}

function frageLesen(): any | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(FERN_DIR, 'anfrage.json'), 'utf8'));
  } catch {
    return null;
  }
}

const ANTWORTEN: Record<string, string[]> = {
  bestaetigung: ['ja', 'abbruch'],
  auswahl: ['ok', 'abbruch'],
  plan: ['starten', 'aendern', 'abbruch'],
};

function aktionAntwort(cmd: any): Ergebnis {
  const frage = frageLesen();
  if (!frage || frage.id !== cmd.id) return { state: 'error', message: 'Frage ist nicht mehr offen' };
  const antwort = String(cmd.antwort);
  if (!(ANTWORTEN[frage.art] ?? []).includes(antwort)) return { state: 'error', message: 'Ungültige Antwort' };
  const daten: any = { id: frage.id, antwort };
  if (frage.art === 'auswahl' && antwort === 'ok') {
    const nummern = new Set((frage.objekte ?? []).map((o: any) => Number(o.nr)));
    const auswahl = (Array.isArray(cmd.auswahl) ? cmd.auswahl : []).map(Number)
      .filter((n: number) => nummern.has(n));
    if (!auswahl.length) return { state: 'error', message: 'Kein Objekt gewählt' };
    daten.auswahl = auswahl;
    if (cmd.bereich !== undefined && cmd.bereich !== null) {
      if (!frage.ablage_waehlbar) return { state: 'error', message: 'Keine gemessene Ablage vorhanden' };
      daten.bereich = bereichPruefen(cmd.bereich);
    }
  }
  const ziel = path.join(FERN_DIR, 'antwort.json');
  fs.writeFileSync(ziel + '.tmp', JSON.stringify(daten));
  fs.renameSync(ziel + '.tmp', ziel);
  return { state: 'done', message: 'Antwort übergeben' };
}

// Neue Frage des Programms nach panda-data melden (mit Bild), erledigte Frage wieder löschen
async function frageMelden() {
  if (frageBusy || !token) return;
  frageBusy = true;
  try {
    const frage = frageLesen();
    const id: string | null = frage ? String(frage.id) : null;
    if (id === frageId) return;
    if (frage) {
      const daten: any = { ...frage };
      delete daten.bild;
      if (frage.bild) {
        try {
          daten.bild_b64 = fs.readFileSync(path.join(FERN_DIR, 'anfrage.jpg')).toString('base64');
        } catch {
          /* Bild fehlt: ohne */
        }
      }
      await putFile('anfrage.json', JSON.stringify(daten), `frage ${frage.art}`);
      log(`Frage an die PWA: ${frage.art}${frage.text ? ' – ' + frage.text : ''}`);
      planeTick(500); // Antworten jetzt schneller abholen
    } else {
      await putFile('anfrage.json', JSON.stringify({ id: null }), 'frage erledigt');
    }
    frageId = id;
  } catch (e) {
    log(`Frage melden: ${String(e)}`);
  } finally {
    frageBusy = false;
  }
}

// ---------- Tests aus der PWA (gleiche Befehle wie die VS-Code-Aufgaben) ----------
// Die PWA schickt nur eine ID aus dieser festen Liste. Der Befehl selbst kommt aus
// ~/panda-test/.vscode/tasks.json (eine Quelle für VS Code und PWA).
//   lauf      = wie "Programm starten" (Suchlauf, Fragen kommen in die PWA)
//   ausgabe   = kurz, ohne Eingaben: Ausgabe geht als Text an die PWA
//   terminal  = im Terminal "Panda" am Laborrechner (Eingaben dort, Roboter/Kamera oder lang)
type Aufgabe = { label: string; art: 'lauf' | 'ausgabe' | 'terminal'; roboter?: boolean };
const AUFGABEN: Record<string, Aufgabe> = {
  gpt:        { label: '0 · GPT prüfen', art: 'ausgabe' },
  lauf:       { label: '1 · Lauf mit Suchlauf  ⚠ ROBOTER FÄHRT', art: 'lauf', roboter: true },
  auswertung: { label: '1 · Auswertung letzter Lauf (Text)', art: 'ausgabe' },
  verlauf:    { label: '1 · Verlauf aller Läufe', art: 'ausgabe' },
  anlernen:   { label: '3 · Anlernen  ⚠ ROBOTER FÄHRT', art: 'terminal', roboter: true },
  datenbank:  { label: '3 · Datenbank-Info', art: 'ausgabe' },
  namen:      { label: '4 · Neue GPT-Namen prüfen', art: 'terminal' },
  labels:     { label: '4 · Labels prüfen (Fotos)', art: 'terminal' },
  export:     { label: '4 · Datensatz exportieren', art: 'terminal' },
  probelauf:  { label: '4 · YOLO-Probelauf (Training)', art: 'terminal' },
  tests:      { label: 'Tests (offline)', art: 'terminal' },
};
const AUSGABE_MS = 55_000;          // unter der Wartezeit der PWA (70 s), sonst schickt sie doppelt
const AUSGABE_MAX = 8_000;          // so viele Zeichen Ausgabe zurück (Ende der Ausgabe)
const BERICHT_DATEI = path.join(FERN_DIR, 'bericht.html');

function aufgabenBefehl(label: string): string | null {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(PANDA_DIR, '.vscode', 'tasks.json'), 'utf8'));
    const a = (t.tasks ?? []).find((x: any) => x.label === label);
    return a && typeof a.command === 'string' ? a.command : null;
  } catch {
    return null;
  }
}

function shellAusfuehren(befehl: string, ms: number): Promise<{ ok: boolean; ausgabe: string }> {
  return new Promise((res) => {
    execFile('bash', ['-lc', befehl], { cwd: path.join(PANDA_DIR, 'v2'), timeout: ms, maxBuffer: 4_000_000,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, stdout, stderr) => {
      // eslint-disable-next-line no-control-regex
      let text = (String(stdout) + (stderr ? '\n' + String(stderr) : '')).replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (err && (err as any).killed) text += `\n(abgebrochen nach ${Math.round(ms / 1000)} s)`;
      if (text.length > AUSGABE_MAX) text = '…\n' + text.slice(-AUSGABE_MAX);
      res({ ok: !err, ausgabe: text });
    });
  });
}

async function berichtErzeugen(): Promise<{ ok: boolean; ausgabe: string }> {
  fs.mkdirSync(FERN_DIR, { recursive: true });
  return shellAusfuehren(`../bin/python werkzeuge/lauf_auswerten.py --html '${BERICHT_DATEI}'`, AUSGABE_MS);
}

async function aktionAufgabe(cmd: any): Promise<Ergebnis> {
  const id = String(cmd.aufgabe);
  const a = Object.prototype.hasOwnProperty.call(AUFGABEN, id) ? AUFGABEN[id] : undefined;
  if (!a) return { state: 'error', message: 'Unbekannte Aufgabe' };
  if (a.art === 'lauf') return aktionStart({ objekt: null });
  const befehl = aufgabenBefehl(a.label);
  if (!befehl) return { state: 'error', message: `„${a.label}“ fehlt in ~/panda-test/.vscode/tasks.json – git pull?` };
  if (a.art === 'ausgabe') {
    const r = await shellAusfuehren(befehl, AUSGABE_MS);
    return { state: r.ok ? 'done' : 'error', message: r.ok ? `${a.label}: fertig` : `${a.label}: Fehler`,
      ausgabe: r.ausgabe };
  }
  if (startZeit || await programmLaeuft()) return { state: 'error', message: 'Programm läuft gerade – erst nach dem Ende' };
  const belegt = terminalBelegt();
  if (belegt) return { state: 'error', message: `Terminal „Panda“ ist noch belegt (${belegt}) – erst dort beenden` };
  // F35: Testmodus gilt für jeden Startweg – Roboteraufgaben laufen dann nur mit --dry-run
  const testmodus = !!a.roboter && DRY_RUN;
  if (a.roboter) {   // Kamera für das Programm freigeben, Vorschau nicht wieder starten
    sperreBis = Date.now() + START_SPERRE_MS;
    await vorschauStoppen();
  }
  imTerminalStarten(a.label, `cd ~/panda-test/v2 && ${befehl}${testmodus ? ' --dry-run' : ''}`);
  return { state: 'done', message: `${a.label}: läuft im Terminal „Panda“ am Laborrechner (Eingaben dort)`
    + (testmodus ? ' – Testmodus, Roboter fährt nicht' : '') };
}

// Stopp aus der PWA: wie Strg+C am Laborrechner. Version 2 fängt das ab (KeyboardInterrupt):
// Regler sauber beenden, Arm bleibt stehen (kein Heimfahren). Nur EIN Signal schicken, ein zweites
// würde das Aufräumen unterbrechen. Kein Not-Halt: eine laufende Fahrt endet erst noch.
// Nur echte Python-Prozesse des Programms (nicht etwa eine Shell, deren Befehlszeile den Namen enthält).
function programmPids(): number[] {
  const pids: number[] = [];
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const argv = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0').filter(Boolean);
      if (argv.length && /^python/.test(path.basename(argv[0]))
          && argv.slice(1).some((a) => ROBOTER_SKRIPTE.includes(path.basename(a)))) pids.push(Number(name));
    } catch {
      /* Prozess schon weg */
    }
  }
  return pids;
}

async function signalAnProgramm(): Promise<boolean> {
  let ok = false;
  for (const pid of programmPids()) {
    try {
      process.kill(pid, 'SIGINT');
      ok = true;
    } catch {
      /* schon beendet */
    }
  }
  return ok;
}

async function aktionStopp(): Promise<Ergebnis> {
  if (await programmLaeuft()) {
    const ok = await signalAnProgramm();
    log(`Stopp aus der PWA: ${ok ? 'Strg+C an das Programm gesendet' : 'Signal fehlgeschlagen'}`);
    return ok
      ? { state: 'done', message: 'Stopp gesendet – der Arm bleibt nach der aktuellen Bewegung stehen.' }
      : { state: 'error', message: 'Stopp fehlgeschlagen – am Laborrechner Strg+C oder Not-Halt.' };
  }
  const belegt = terminalBelegt();
  if (belegt && terminal && terminal.exitStatus === undefined) {
    terminal.sendText('\x03', false);   // Strg+C im Terminal „Panda“ (z. B. Anlernen)
    log(`Stopp aus der PWA: Strg+C im Terminal „Panda“ (${belegt})`);
    return { state: 'done', message: `Stopp gesendet an „${belegt}“ im Terminal „Panda“.` };
  }
  return { state: 'error', message: 'Es läuft gerade nichts, das gestoppt werden kann.' };
}

// Aktionen nacheinander, egal ob sie über GitHub oder direkt über den Tunnel kommen
let aktionKette: Promise<unknown> = Promise.resolve();
function aktionSeriell(cmd: any): Promise<Ergebnis> {
  // Stopp nie hinter andere Befehle einreihen
  if (String(cmd?.action) === 'stopp') return aktionStopp();
  const lauf = aktionKette.then(() => runAction(cmd));
  aktionKette = lauf.catch(() => undefined);
  return lauf;
}

async function runAction(cmd: any): Promise<Ergebnis> {
  const action = String(cmd.action);
  if (!ALLOWED_ACTIONS.includes(action)) return { state: 'error', message: 'Aktion nicht erlaubt' };
  if (action === 'start') return aktionStart(cmd);
  if (action === 'erkennen') return aktionErkennen();
  if (action === 'pose') return aktionPose(cmd);
  if (action === 'antwort') return aktionAntwort(cmd);
  if (action === 'aufgabe') return aktionAufgabe(cmd);
  if (action === 'objekt_anlegen') {
    if (await programmLaeuft() || startZeit) return { state: 'error', message: 'Objekte nur im Leerlauf hinzufügen' };
    const name = String(cmd.name || '').trim();
    const beschreibung = String(cmd.beschreibung || '').trim();
    if (!OBJEKT_RE.test(name) || !beschreibung || beschreibung.length > 500) return { state: 'error', message: 'Name oder Beschreibung ungültig' };
    await pythonWerkzeug('pwa_objekt.py', [name, beschreibung]);
    erkennungZeit = 0;
    return { state: 'done', message: 'Objektbeschreibung gespeichert. Für die Erkennung ist noch Training nötig.' };
  }
  return { state: 'error', message: 'Unbekannte Aktion' };
}

// ---------- Ablauf ----------

async function pollCommands() {
  const names = (await listDir('commands')).filter((n) => n.endsWith('.json')).sort();
  for (const name of names) {
    const id = name.replace(/\.json$/, '');
    if (processed.has(id)) continue;
    processed.add(id);

    if (!(await claim(id))) {
      log(`Befehl ${id}: bereits von einem anderen Agent übernommen`);
      continue;
    }

    let result: Ergebnis;
    try {
      const file = await getFile(`commands/${name}`);
      if (!file) throw new Error('Befehlsdatei nicht gefunden');
      const cmd = JSON.parse(file.text);
      const age = Date.now() - new Date(cmd.createdAt).getTime();
      if (!(age <= MAX_COMMAND_AGE_MS)) {
        result = { state: 'expired', message: 'Befehl war zu alt und wurde nicht ausgeführt' };
      } else {
        result = await aktionSeriell(cmd);
      }
    } catch (e) {
      result = { state: 'error', message: String(e instanceof Error ? e.message : e) };
    }
    log(`Befehl ${id}: ${result.state}${result.message ? ' – ' + result.message : ''}`);
    await putFile(
      `results/${id}.json`,
      JSON.stringify({ ...result, finishedAt: new Date().toISOString() }),
      `result ${id}`
    );
  }
}

async function heartbeat(laeuft: boolean) {
  await putFile(
    'status.json',
    JSON.stringify({
      state: laeuft ? 'Programm läuft' : 'Bereit',
      lastSeen: new Date().toISOString(),
      dryRun: DRY_RUN,
      kamera: tunnelUrl ? { url: tunnelUrl, key: KAMERA_KEY } : null,
      letzterLauf,
    }),
    'heartbeat'
  );
}

async function kameraPflegen(): Promise<boolean> {
  const laeuft = await programmLaeuft();
  if (laeuft) sperreBis = Math.max(sperreBis, Date.now() + NACH_PROGRAMM_MS);
  if (laeuft !== programmLief) {
    programmLief = laeuft;
    lastBeat = 0; // Status sofort melden
    if (laeuft) log('Programm läuft');
  }
  // Lauf vorbei? Programm läuft nicht (mehr) und hat seit dem Start ins Log geschrieben
  if (startZeit && !laeuft) {
    const geschrieben = logMtime() > startLogMtime;
    if (geschrieben && Date.now() - startZeit > 3000) {
      letzterLauf = laufErgebnis();
      log(`Programm beendet: ${letzterLauf?.meldung ?? '(keine Meldung)'}`);
      startZeit = 0;
      sperreBis = Date.now() + NACH_PROGRAMM_MS;
      lastBeat = 0;
    } else if (Date.now() - startZeit > START_SPERRE_MS) {
      letzterLauf = {
        zeit: '',
        meldung: 'Programm ist nicht gestartet – Fehler im Terminal „Panda“ am Laptop (z. B. git pull).',
        fehler: true,
      };
      log('Programm ist nicht gestartet');
      startZeit = 0;
      lastBeat = 0;
    }
  }
  // Programm weg (z. B. abgestürzt), aber Frage liegt noch: aufräumen. Nicht, solange das vom Agent
  // gestartete Skript im Terminal „Panda“ noch läuft: dann wartet das Programm noch auf die Antwort
  // (die Prozesssuche kann es kurz übersehen) – sonst verschwände eine offene Auswahl in der PWA.
  if (!laeuft && Date.now() > sperreBis && frageLesen() && !terminalBelegt()) {
    fs.rmSync(path.join(FERN_DIR, 'anfrage.json'), { force: true });
    fs.rmSync(path.join(FERN_DIR, 'anfrage.jpg'), { force: true });
  }
  // Läuft das Programm, liefert dessen eigener Kameradienst das Bild auf demselben Port.
  if (!laeuft && Date.now() > sperreBis) vorschauStarten();
  proxyStarten();
  tunnelStarten();
  return laeuft;
}

function planeTick(ms: number) {
  if (beendet) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    await tick();
    planeTick(frageId || startZeit ? POLL_FRAGE_MS : POLL_MS);
  }, ms);
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const laeuft = await kameraPflegen();
    await pollCommands();
    if (Date.now() - lastBeat >= HEARTBEAT_MS) {
      await heartbeat(laeuft);
      lastBeat = Date.now();
    }
    setStatus(laeuft ? 'Programm läuft' : 'online');
  } catch (e) {
    log(`Fehler: ${String(e)}`);
    setStatus('Fehler (siehe Ausgabe)');
  } finally {
    busy = false;
  }
}

async function startAgent() {
  if (started) return;
  started = true;
  try {
    // Bereits bearbeitete Befehle merken, damit nichts doppelt läuft
    for (const n of await listDir('results')) processed.add(n.replace(/\.json$/, ''));
  } catch (e) {
    log(`Start-Fehler: ${String(e)}`);
  }
  await tick();
  planeTick(POLL_MS);
  frageTimer = setInterval(frageMelden, FRAGE_MS);
  log(`Agent gestartet${DRY_RUN ? ' (Testmodus: Roboter fährt nicht)' : ''}`);
}

function allesBeenden() {
  beendet = true;
  if (timer) clearTimeout(timer);
  if (frageTimer) clearInterval(frageTimer);
  vorschau?.kill('SIGTERM');
  tunnel?.kill('SIGTERM');
  proxy?.close();
}

export async function activate(context: vscode.ExtensionContext) {
  out = vscode.window.createOutputChannel('Panda Agent');
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  statusItem.text = 'Panda: …';
  statusItem.show();
  context.subscriptions.push(out, statusItem);
  context.subscriptions.push({ dispose: allesBeenden });

  context.subscriptions.push(
    vscode.commands.registerCommand('panda.setToken', async () => {
      const t = await vscode.window.showInputBox({
        prompt: 'GitHub-Token für das Repo panda-data (Laptop-Token)',
        password: true,
        ignoreFocusOut: true,
      });
      if (!t) return;
      token = t.trim();
      await context.secrets.store('panda.token', token);
      vscode.window.showInformationMessage('Panda: Token gespeichert.');
      startAgent();
    })
  );

  token = await context.secrets.get('panda.token');
  if (!token) {
    setStatus('Token fehlt');
    vscode.window.showWarningMessage(
      'Panda: Bitte "Panda: GitHub-Token setzen" über Strg+Shift+P ausführen.'
    );
    return;
  }
  startAgent();
}

export function deactivate() {
  allesBeenden();
}
