import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import * as http from 'http';
import * as crypto from 'crypto';
import { spawn, execFile, ChildProcess } from 'child_process';

// ===== HIER ANPASSEN =====
const OWNER = 'Roaki23';
const REPO = 'panda-data';

// Robotercode (Clone von Bori1105/panda_realsense)
const PANDA_DIR = path.join(os.homedir(), 'panda-test');
const KAMERA_DIR = path.join(PANDA_DIR, 'RealSense');
const KAMERA_PY = path.join(KAMERA_DIR, 'venv', 'bin', 'python');
const CLOUDFLARED = path.join(os.homedir(), '.local', 'bin', 'cloudflared');

// true: Roboter fährt nicht (--dry-run). Erst auf false setzen, wenn alles getestet ist
// und jemand mit Not-Halt am Roboter steht.
const DRY_RUN = true;
// =========================

const ALLOWED_ACTIONS = ['start', 'erkennen'];
const POLL_MS = 10_000;              // Befehle alle 10 s abfragen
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
let timer: ReturnType<typeof setInterval> | undefined;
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
let beendet = false;

type Init = { method?: string; body?: string; headers?: Record<string, string> };
type Ergebnis = { state: string; message?: string };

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

async function putFile(p: string, text: string, message: string) {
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
    execFile('pgrep', ['-f', 'python.* panda_kamera_hoch\\.py'], (err) => res(!err));
  });
}

// ---------- Kamera-Vorschau (Kameradienst allein, solange kein Programm läuft) ----------

function vorschauStarten() {
  if (vorschau || beendet) return;
  if (Date.now() - vorschauLetzterStart < 60_000) return; // nach Fehlern nicht ständig neu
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

function proxyStarten() {
  if (proxy) return;
  proxy = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.searchParams.get('key') !== KAMERA_KEY || !['/stream', '/bild.jpg'].includes(url.pathname)) {
      res.writeHead(403);
      res.end();
      return;
    }
    const up = http.get({ host: '127.0.0.1', port: KAMERA_PORT, path: url.pathname }, (r) => {
      res.writeHead(r.statusCode ?? 502, {
        'Content-Type': r.headers['content-type'] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      r.pipe(res);
    });
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(503);
      res.end();
    });
    req.on('close', () => up.destroy());
  });
  proxy.on('error', (e) => log(`Kamera-Zugang: ${String(e)}`));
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

// ---------- Aktionen ----------

function startBefehl(objekt: string | null): string {
  const teile = [
    'cd ~/panda-test',
    'git pull --ff-only',
    // --ohne-scan/--ohne-bild: keine Klick-Fenster am Laptop, Auswahl kommt aus der PWA
    './bin/python panda_kamera_hoch.py --ohne-scan --ohne-bild' +
      (objekt ? ` --klassen '${objekt}'` : '') +
      (DRY_RUN ? ' --dry-run' : ''),
  ];
  return teile.join(' && ');
}

function runInTerminal(command: string) {
  if (!terminal || terminal.exitStatus !== undefined) {
    terminal = vscode.window.createTerminal('Panda');
  }
  terminal.show(true);
  terminal.sendText(command);
}

async function aktionStart(cmd: any): Promise<Ergebnis> {
  if (await programmLaeuft()) return { state: 'error', message: 'Programm läuft bereits' };
  let objekt: string | null = null;
  if (cmd.objekt !== undefined && cmd.objekt !== null && cmd.objekt !== '') {
    objekt = String(cmd.objekt);
    if (!OBJEKT_RE.test(objekt)) return { state: 'error', message: 'Ungültiger Objektname' };
  }
  sperreBis = Date.now() + START_SPERRE_MS;
  await vorschauStoppen();
  runInTerminal(startBefehl(objekt));
  return { state: 'done', message: objekt ? `gestartet: ${objekt}` : 'gestartet' };
}

async function aktionErkennen(): Promise<Ergebnis> {
  if (await programmLaeuft()) return { state: 'error', message: 'Programm läuft gerade' };
  if (!vorschau) return { state: 'error', message: 'Kamera nicht bereit' };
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
  const json = JSON.stringify({ objects: objekte, zeit: new Date().toISOString() });
  await putFile('objects.json', json, 'objects');
  lastObjectsJson = json;
  return { state: 'done', message: `${objekte.length} Objektart(en) erkannt` };
}

async function runAction(cmd: any): Promise<Ergebnis> {
  const action = String(cmd.action);
  if (!ALLOWED_ACTIONS.includes(action)) return { state: 'error', message: 'Aktion nicht erlaubt' };
  if (action === 'start') return aktionStart(cmd);
  if (action === 'erkennen') return aktionErkennen();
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
        result = await runAction(cmd);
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
    log(laeuft ? 'Programm läuft' : 'Programm beendet');
  }
  // Läuft das Programm, liefert dessen eigener Kameradienst das Bild auf demselben Port.
  if (!laeuft && Date.now() > sperreBis) vorschauStarten();
  proxyStarten();
  tunnelStarten();
  return laeuft;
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
  timer = setInterval(tick, POLL_MS);
  log(`Agent gestartet${DRY_RUN ? ' (Testmodus: Roboter fährt nicht)' : ''}`);
}

function allesBeenden() {
  beendet = true;
  if (timer) clearInterval(timer);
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
