// penpot-mcp-keeper: keeps one Penpot tab open, with no window, connected to Penpot's MCP server, so agents can
// design in Penpot without anyone keeping a browser open (2026-11-30). Penpot runs every MCP action inside its
// web app through its MCP plugin, so a connected tab has to exist somewhere: this is that tab.
//
//   node keeper.mjs --login     a visible window: sign in to Penpot (and open a file, or it makes "Agents");
//                               it saves the sign-in and the file and closes by itself
//   node keeper.mjs --probe     no window: open the file, list the menus it finds, save probe.png (for debugging)
//   POST http://127.0.0.1:9011/open {"fileId", "teamId"}   while running: switch the tab to another file (a DropBox
//                               design project) and answer once MCP is connected there; one switch at a time.
//                               KEEPER_PORT sets the port.
//   node keeper.mjs             no window: open the file, click File → MCP Server → Connect, and keep it connected
//                               (checks every minute; reconnects, or reloads the file, when the connection drops)
//
// Files next to this script (all private, git-ignored): profile/ (the browser profile), session.json (Penpot's
// sign-in cookies: Penpot sets them for the browser session only, so they are saved here and restored on start),
// state.json (the file's address), keeper.log. PENPOT_URL sets Penpot's address (default http://localhost:9001).
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const stateFile0 = join(here, 'state.json');
const PENPOT = process.env.PENPOT_URL || (() => { try { return JSON.parse(readFileSync(stateFile0, 'utf8')).penpotUrl; } catch { return ''; } })() || 'http://localhost:9001';
const stateFile = join(here, 'state.json');
const log = (...a) => {
  const line = `${new Date().toISOString()} ${a.join(' ')}`;
  console.log(line);
  try { appendFileSync(join(here, 'keeper.log'), line + '\n'); } catch {}
};
const readState = () => { try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return {}; } };
const mode = process.argv[2] || '';

const context = await chromium.launchPersistentContext(join(here, 'profile'), {
  headless: mode !== '--login', viewport: { width: 1440, height: 900 },
  // A background tab must not be throttled or frozen: Penpot stops answering MCP while its tab is suspended.
  args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
});
const page = context.pages()[0] || await context.newPage();
const sessionFile = join(here, 'session.json');

// Penpot's auth cookie has no expiry, so the browser drops it when it closes: keep a copy, with an expiry.
async function saveSession() {
  const cookies = (await context.cookies(PENPOT)).filter(c => c.name !== 'dropbox_penpot_key')
    .map(c => ({ ...c, expires: c.expires > 0 ? c.expires : Math.floor(Date.now() / 1000) + 30 * 86400 }));
  if (cookies.length) writeFileSync(sessionFile, JSON.stringify(cookies, null, 1), { mode: 0o600 });
  return cookies.length;
}
try { await context.addCookies(JSON.parse(readFileSync(sessionFile, 'utf8'))); } catch {}
// Penpot served through DropBox (PENPOT_URL https://…:9444): DropBox lets this browser in with a key, sent as a
// cookie so Penpot's WebSockets (the MCP plugin) carry it too. PENPOT_PROXY_KEY_FILE, default DropBox's file.
const keyFile = process.env.PENPOT_PROXY_KEY_FILE || join(process.env.HOME, '.config/dropbox/penpot-keeper-key');
try {
  const key = readFileSync(keyFile, 'utf8').trim();
  if (key && PENPOT.startsWith('https://')) await context.addCookies([{ name: 'dropbox_penpot_key', value: key, url: PENPOT, httpOnly: true, secure: true, sameSite: 'Lax' }]);
} catch {}

// Penpot's own API, called from the signed-in page (the auth cookie goes with it).
const rpc = (cmd, body) => page.evaluate(async ([cmd, body]) => {
  const r = await fetch('/api/rpc/command/' + cmd, { method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [cmd, body]);

if (mode === '--login') {
  await page.goto(readState().fileUrl || PENPOT);
  // No key press needed: wait until the window is signed in (the dashboard or a file shows), then a little longer
  // in case a file is being opened, and save.
  console.log('Sign in to Penpot in the window (opening a file is optional). It saves and closes by itself once you are in.');
  const signedIn = async () => (await rpc('get-profile', {}).catch(() => null))?.body?.email;
  for (let i = 0; ; i++) {
    if (/dashboard|workspace/.test(page.url()) && await signedIn()) break;
    if (i > 900) { console.log('Gave up after 30 minutes without a sign-in.'); await context.close(); process.exit(1); }
    await page.waitForTimeout(2000);
  }
  console.log('Signed in. Saving in 20 seconds (open a file now if you want a particular one)…');
  await page.waitForTimeout(20_000);
  let url = page.url();
  if (!/file-id=/.test(url)) {   // no file open: make one named "Agents" in the team's Drafts
    const team = (url.match(/team-id=([\w-]+)/) || [])[1];
    const projects = team && await rpc('get-projects', { teamId: team });
    const drafts = projects?.body?.find?.(p => p.isDefault) || projects?.body?.[0];
    const made = drafts && await rpc('create-file', { name: 'Agents', projectId: drafts.id });
    if (made?.status === 200) {
      url = `${PENPOT}/#/workspace?team-id=${team}&file-id=${made.body.id}` + (made.body.data?.pages?.[0] ? `&page-id=${made.body.data.pages[0]}` : '');
      console.log('No file was open: created "Agents" in Drafts.');
    } else {
      console.log(`That page (${url}) is not a design file and no file could be created (${made?.status || projects?.status}). Open a file and run --login again.`);
      await context.close();
      process.exit(1);
    }
  }
  const saved = await saveSession();
  writeFileSync(stateFile, JSON.stringify({ fileUrl: url, saved: new Date().toISOString() }, null, 2));
  console.log(`Saved the sign-in (${saved} cookies) and the file. The keeper will open:`, url);
  await context.close();
  process.exit(0);
}

let { fileUrl } = readState();
if (!fileUrl) {
  log('No file yet: run `node keeper.mjs --login` first.');
  await context.close();
  process.exit(2);
}

async function openFile() {
  // Another file of the same Penpot differs only after '#': Penpot's app would not reload, so reload it.
  await page.goto(fileUrl, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  if (/login|auth/.test(page.url())) throw new Error('signed out: run `node keeper.mjs --login` again');
  // The workspace loads its fonts, plugins and the file; the MCP plugin shows its button when ready.
  await page.getByText('MCP', { exact: true }).first().waitFor({ state: 'visible', timeout: 45_000 }).catch(() => {});
  await page.waitForTimeout(2000);
}

// Penpot 2.18: the workspace toolbar has an "MCP" button; the MCP plugin connects when the file opens, and the
// button's popover says "MCP connected". When it does not, clicking it offers Connect / Reconnect (by its words).
const mcpButton = () => page.getByText('MCP', { exact: true }).first();

async function isConnected() {
  try {
    const b = mcpButton();
    if (!(await b.isVisible({ timeout: 5000 }))) return false;
    await b.hover();
    await page.waitForTimeout(600);
    let on = await page.getByText('MCP connected', { exact: true }).first().isVisible({ timeout: 1000 }).catch(() => false);
    if (!on) {   // the status shows on click in some versions
      await b.click();
      await page.waitForTimeout(800);
      on = await page.getByText('MCP connected', { exact: true }).first().isVisible({ timeout: 1000 }).catch(() => false);
      await page.keyboard.press('Escape');
    }
    await page.mouse.move(700, 600);
    return on;
  } catch { return false; }
}

async function connect() {
  if (await isConnected()) return 'connected';
  const b = mcpButton();
  if (!(await b.isVisible({ timeout: 5000 }).catch(() => false))) throw new Error('no MCP button: is MCP enabled for this Penpot (enable-mcp)?');
  await b.click();
  await page.waitForTimeout(800);
  for (const t of ['Connect', 'Reconnect', 'Connect to MCP server', 'Connect MCP']) {
    const el = page.getByText(t, { exact: true }).first();
    if (await el.isVisible({ timeout: 1000 }).catch(() => false)) { await el.click(); break; }
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(3000);
  if (await isConnected()) return 'connected';
  throw new Error('MCP did not connect');
}

if (mode === '--probe') {
  await openFile();
  const items = async () => (await page.locator('button, [role="menuitem"], li, a').allInnerTexts()).map(s => s.trim()).filter(s => s && s.length < 40);
  console.log('Visible items:', [...new Set(await items())].slice(0, 80).join(' | '));
  console.log('MCP connected:', await isConnected());
  await page.screenshot({ path: join(here, 'probe.png') });
  console.log('Screenshot: probe.png');
  await context.close();
  process.exit(0);
}

// Switch to another file on request (DropBox's design projects): one at a time, answered when MCP is connected.
let queue = Promise.resolve();
const fileOf = u => (u.match(/file-id=([\w-]+)/) || [])[1];
createServer((req, res) => {
  const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET' && req.url === '/status') return reply(200, { file: fileOf(fileUrl) });
  if (req.method !== 'POST' || req.url !== '/open') return reply(404, { error: 'POST /open {fileId, teamId}' });
  let body = '';
  req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
  req.on('end', () => {
    let want;
    try { want = JSON.parse(body); } catch { return reply(400, { error: 'JSON body: {fileId, teamId}' }); }
    if (!/^[\w-]{8,64}$/.test(want.fileId || '') || (want.teamId && !/^[\w-]{8,64}$/.test(want.teamId))) return reply(400, { error: 'bad fileId or teamId' });
    queue = queue.then(async () => {
      try {
        if (fileOf(fileUrl) !== want.fileId) {
          fileUrl = `${PENPOT}/#/workspace?${want.teamId ? `team-id=${want.teamId}&` : ''}file-id=${want.fileId}`;
          await openFile();
          log('switched to file', want.fileId, await connect());
        } else if (!(await isConnected())) {
          log('reconnecting on request', await connect());
        }
        reply(200, { file: want.fileId, connected: true });
      } catch (e) {
        log('switch failed:', e.message, 'at', page.url().replace(/file-id=[\w-]+/, 'file-id=…'));
        await page.screenshot({ path: join(here, 'switch-failed.png') }).catch(() => {});
        reply(502, { error: e.message });
      }
    });
  });
}).listen(Number(process.env.KEEPER_PORT || 9011), '127.0.0.1');

// Keep it connected.
let failures = 0, started = false;
for (;;) {
  try {
    await queue;   // a switch in progress finishes first
    if (!started || !(await isConnected())) {
      if (started) log('not connected: reconnecting');
      if (failures % 3 === 0) await openFile();   // every third failure reloads the file
      log(await connect());
      started = true;
      await saveSession();   // keep the refreshed sign-in
    }
    failures = 0;
  } catch (e) {
    failures++;
    log('problem:', e.message, `(try ${failures})`);
    if (/signed out/.test(e.message)) { await context.close(); process.exit(3); }
    if (failures >= 10) { await page.screenshot({ path: join(here, 'failed.png') }).catch(() => {}); await context.close(); process.exit(1); }   // launchd starts it again
  }
  await page.waitForTimeout(60_000);
}
