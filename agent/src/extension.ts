import * as vscode from 'vscode';
import * as path from 'path';

// ===== HIER ANPASSEN =====
const OWNER = 'Roaki23';
const REPO = 'panda-data';
// Wird im VS-Code-Terminal ausgeführt. Später durch deinen echten Befehl ersetzen,
// z. B. 'python3 panda.py'
// Holt vor jedem Start den neuesten Stand des aktuellen Branches von GitHub
// (Bori1105/panda_realsense). Schlägt das Holen fehl, startet das Programm nicht.
// --dry-run: Roboter fährt nicht. Erst entfernen, wenn alles getestet ist
// und jemand mit Not-Halt am Roboter steht.
const START_COMMAND =
  'cd ~/panda-test && git pull --ff-only && ./bin/python panda_kamera_hoch.py --dry-run';
// =========================

// Nur diese Aktionen darf die PWA auslösen. Alles andere wird abgelehnt.
const ALLOWED_ACTIONS = ['start', 'repeat'];
const POLL_MS = 10_000;             // Befehle alle 10 s abfragen
const HEARTBEAT_MS = 60_000;        // Lebenszeichen alle 60 s
const MAX_COMMAND_AGE_MS = 180_000; // ältere Befehle werden nicht mehr ausgeführt

const API = `https://api.github.com/repos/${OWNER}/${REPO}/contents`;

let token: string | undefined;
let terminal: vscode.Terminal | undefined;
let lastCommand: string | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let started = false;
let busy = false;
let lastBeat = 0;
let lastObjectsJson = '';
const processed = new Set<string>();
let out: vscode.OutputChannel;
let statusItem: vscode.StatusBarItem;

type Init = { method?: string; body?: string; headers?: Record<string, string> };

function log(msg: string) {
  out.appendLine(`${new Date().toISOString()}  ${msg}`);
}

function setStatus(text: string) {
  statusItem.text = `Panda: ${text}`;
}

function toB64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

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

function runInTerminal(command: string) {
  if (!terminal || terminal.exitStatus !== undefined) {
    terminal = vscode.window.createTerminal('Panda');
  }
  terminal.show(true);
  terminal.sendText(command);
  lastCommand = command;
}

function runAction(action: string): { state: string; message?: string } {
  if (!ALLOWED_ACTIONS.includes(action)) {
    return { state: 'error', message: 'Aktion nicht erlaubt' };
  }
  if (action === 'start') {
    runInTerminal(START_COMMAND);
    return { state: 'done' };
  }
  if (action === 'repeat') {
    if (!lastCommand) return { state: 'error', message: 'Noch nichts gestartet' };
    runInTerminal(lastCommand);
    return { state: 'done' };
  }
  return { state: 'error', message: 'Unbekannte Aktion' };
}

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

    let result: { state: string; message?: string };
    try {
      const file = await getFile(`commands/${name}`);
      if (!file) throw new Error('Befehlsdatei nicht gefunden');
      const cmd = JSON.parse(file.text);
      const age = Date.now() - new Date(cmd.createdAt).getTime();
      if (!(age <= MAX_COMMAND_AGE_MS)) {
        result = { state: 'expired', message: 'Befehl war zu alt und wurde nicht ausgeführt' };
      } else {
        result = runAction(String(cmd.action));
      }
    } catch (e) {
      result = { state: 'error', message: String(e) };
    }
    log(`Befehl ${id}: ${result.state}`);
    await putFile(
      `results/${id}.json`,
      JSON.stringify({ ...result, finishedAt: new Date().toISOString() }),
      `result ${id}`
    );
  }
}

async function syncObjects() {
  // Listet Dateien im Ordner "objects" des geöffneten Projekts
  const files = await vscode.workspace.findFiles('objects/*');
  const names = files.map((f) => path.basename(f.fsPath)).sort();
  const json = JSON.stringify({ objects: names });
  if (json === lastObjectsJson) return;
  await putFile('objects.json', json, 'objects');
  lastObjectsJson = json;
}

async function heartbeat() {
  await putFile(
    'status.json',
    JSON.stringify({ state: 'Bereit', lastSeen: new Date().toISOString() }),
    'heartbeat'
  );
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    await pollCommands();
    if (Date.now() - lastBeat >= HEARTBEAT_MS) {
      await syncObjects();
      await heartbeat();
      lastBeat = Date.now();
    }
    setStatus('online');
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
  log('Agent gestartet');
}

export async function activate(context: vscode.ExtensionContext) {
  out = vscode.window.createOutputChannel('Panda Agent');
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  statusItem.text = 'Panda: …';
  statusItem.show();
  context.subscriptions.push(out, statusItem);
  context.subscriptions.push({ dispose: () => timer && clearInterval(timer) });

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
  if (timer) clearInterval(timer);
}
