// wizard-mail issue 93 (switch agent-links): the links Mail's tools give the agent, tapped in a chat in the real Wizard
// phone and desktop shells (SHELL_DIR = a wizard-ux checkout). The links come from Mail's own MCP over a stand-in Gmail
// (links_server.py), and Mail's pages and API are the real server. A draft link opens that draft in the Send screen, also
// with Mail already open, after an edit, and not over a mail being written; a folder link opens Drafts; a message link
// opens the message; a sent draft says so. SHOTS=<dir> saves pictures. Exit 0 holds, 1 broken, 77 cannot run.
const {createRequire} = require('module');
const fs = require('fs'), path = require('path'), http = require('http'), {spawn} = require('child_process');
let chromium; try { ({chromium} = createRequire((process.env.NODE_PATH || __dirname) + '/')('playwright')); } catch (e) { console.log('no playwright'); process.exit(77); }
const SHELL = process.env.SHELL_DIR ? path.resolve(process.env.SHELL_DIR, 'web') : '';
if (!SHELL || !fs.existsSync(path.join(SHELL, 'core/deeplink.js'))) { console.log('SHELL_DIR is not a wizard-ux checkout'); process.exit(77); }
const TYPES = {'.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2'};
const APP = {id: 'wizard-mail', name: 'Mail', url: '/wizard-mail/', source: 'apps.json'};
const fails = [], seen = [];
const ok = (cond, what, detail) => (cond ? seen : fails).push(what + (!cond && detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
const now = Date.now() / 1000;
const startMail = () => new Promise((done, fail) => {
  const child = spawn('python3', ['links_server.py'], {cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore']});
  child.stdout.once('data', d => done({...JSON.parse(d), stop: () => child.kill()}));
  child.once('exit', () => fail(new Error('links_server.py stopped')));
});
// Mail behind Wizard's login, as on a box.
const proxy = (mail, req, rel) => new Promise((done, fail) => {
  const body = req.postDataBuffer(), h = req.headers();
  const headers = {host: mail.host, 'tailscale-user-login': 'owner@example.com', 'sec-fetch-site': 'same-origin'};
  for (const k of ['content-type', 'x-wizard-request', 'x-wizard-switch']) if (h[k]) headers[k] = h[k];
  if (req.method() === 'POST') { headers.origin = 'https://' + mail.host; headers['content-length'] = body ? body.length : 0; }
  const r = http.request({host: '127.0.0.1', port: mail.port, path: '/' + rel, method: req.method(), headers}, res => {
    const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => done({status: res.statusCode, contentType: res.headers['content-type'] || 'text/plain', body: Buffer.concat(parts)}));
  });
  r.on('error', fail); if (body) r.write(body); r.end();
});
async function run(browser, phone, w, h) {
  const tag = `${phone ? 'phone' : 'desktop'} ${w}px`, mail = await startMail();
  const said = `I saved your reply to Anna as a draft: [Open the draft to Anna](${mail.link}). All of them are in [Drafts](${mail.folder}), and this came in: [${mail.subject}](${mail.message}).`;
  const thread = {id: 'links', title: 'Reply to Anna', source: 'wizard-mobile', status: 'completed', message_count: 2, started_at: now - 600, last_active: now - 20,
    wizard_last_user_at: now - 60, wizard_last_assistant_at: now - 20, wizard_activity_at: now - 20, latest_message: {role: 'assistant', content: 'I saved your reply', timestamp: now - 20}};
  const rows = [{id: 1, session_id: 'links', role: 'user', content: 'Tell Anna Friday works', timestamp: now - 60}, {id: 2, session_id: 'links', role: 'assistant', content: said, timestamp: now - 20}];
  let hold = null;  // the API calls that answer 4 s late
  const ctx = await browser.newContext({viewport: {width: w, height: h}, ...(phone ? {isMobile: true, hasTouch: true} : {}), deviceScaleFactor: process.env.SHOTS ? 2 : 1});
  await ctx.addInitScript(app => { if (window !== top) return; for (const k of ['wos.coached', 'wos.voiceTipSeen', 'wos.rvCoached']) localStorage.setItem(k, 'true'); localStorage.setItem('wos.tour.done', '1'); localStorage.setItem('wux.apps.v1', JSON.stringify([app])); }, APP);
  await ctx.route('https://x.test/**', async route => {
    const req = route.request(), url = new URL(req.url()), pn = decodeURIComponent(url.pathname);
    const json = (b, s = 200) => route.fulfill({status: s, contentType: 'application/json', body: JSON.stringify(b)});
    if (pn.startsWith('/wizard-mail/api/') && hold && hold(pn, url)) await new Promise(r => setTimeout(r, 4000));
    if (pn.startsWith('/wizard-mail/')) return route.fulfill(await proxy(mail, req, url.pathname.slice(13) + url.search));
    if (pn.startsWith('/wizard-os-home/')) {
      const file = path.join(SHELL, pn.slice(16) || 'index.html');
      return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file)}) : route.fulfill({status: 404, body: ''});
    }
    if (pn === '/wizard/v1/apps') return json({apps: [APP]});
    if (pn === '/wizard/hermes/api/sessions') return json({data: [thread], has_more: false});
    if (pn.endsWith('/sessions/links/messages')) return json({object: 'list', data: rows, pagination: {limit: 500, offset: 0, returned: 2}});
    if (pn.endsWith('/sessions/links')) return json({session: thread});
    return json({}, req.method() === 'GET' ? 404 : 403);
  });
  const p = await ctx.newPage(), errs = [];
  p.on('pageerror', e => errs.push(e.message));
  const home = `https://x.test/wizard-os-home/${phone ? 'index.html?phone&' : 'desktop.html?'}session=links`;
  const link = name => p.locator('.bub a', {hasText: name}).last();
  const frame = () => p.frames().find(f => f.url().includes('/wizard-mail/'));
  const shot = name => process.env.SHOTS ? p.screenshot({path: path.join(process.env.SHOTS, `${phone ? 'phone' : 'desktop'}-${w}-${name}.png`)}) : null;
  // Back to the chat: the same thread by its own link, with Mail still open.
  // Once Mail's window covers the chat on a desktop, the link there is clicked in the page.
  let first = true;
  const press = async a => { if (phone) await a.tap(); else if (first) await a.click(); else await a.evaluate(e => e.click()); first = false; };
  const chat = async () => { if (!phone) return; await p.evaluate(() => window.WizCore.deeplink.route('/wizard-os-home/?session=links')); await p.waitForTimeout(1200); };
  const tap = async name => { const a = link(name); await a.waitFor({state: phone ? 'visible' : 'attached', timeout: 20000}); await press(a); await p.waitForTimeout(3500); };
  const look = async () => { const f = frame(); return f ? f.evaluate(() => {
    const d = document.querySelector('dialog.wm-composer[open]'), val = n => d && d.querySelector(`[aria-label="${n}"]`)?.value, send = d && [...d.querySelectorAll('button')].find(b => b.textContent === 'Send'), r = send && send.getBoundingClientRect();
    return {note: d?.querySelector('.wm-cmsg')?.textContent || '', open: !!d, to: val('To'), subject: val('Subject'), body: val('Message'), send: !!r && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight, toast: document.querySelector('.wm-toast, [role=status].on')?.textContent || '',
      folder: document.querySelector('[data-folder][aria-selected=true], [data-folder][aria-current], [data-folder].on')?.dataset.folder, view: document.querySelector('.wm').dataset.view, reading: document.querySelector('.wm-rsubj')?.textContent || '', hash: location.hash}; }) : null; };
  try {
    await p.goto(home); await link('Open the draft').waitFor({timeout: 40000}); await p.waitForTimeout(6000);
    await shot('chat');
    await tap('Open the draft');
    let s = await look();
    ok(s?.open && s.to === 'anna@example.com' && s.subject === 'Re: Dinner on Friday' && /Friday at seven/.test(s.body), `${tag}: the link opens that draft`, s);
    ok(s?.send, `${tag}: Send is on the screen`, s);
    await shot('draft');
    if (!s?.open) return;
    // He changes it and saves: Gmail gives the draft a new message id. The same link opens the changed draft.
    await frame().locator('.wm-composer [aria-label=Subject]').fill('Re: Dinner on Friday, at seven');
    await chat(); await tap('Open the draft'); s = await look();
    ok(s.open && s.subject === 'Re: Dinner on Friday, at seven' && /Save or close this mail/.test(s.note), `${tag}: a mail being written is never replaced`, s);
    await shot('writing');
    await frame().locator('.wm-composer button', {hasText: 'Save draft'}).click(); await p.waitForTimeout(2000);
    await chat(); await tap('Open the draft'); s = await look();
    ok(s.open && s.subject === 'Re: Dinner on Friday, at seven', `${tag}: with Mail open and the draft changed, the link still opens it`, s);
    await chat(); await tap('Drafts'); s = await look();
    ok(!s.open && s.folder === 'drafts' && s.view === 'list', `${tag}: the folder link opens Drafts`, s);
    await shot('folder');
    await chat(); await tap(mail.subject); s = await look();
    ok(!s.open && s.view === 'reader' && s.reading === 'Hello', `${tag}: the message link opens the message`, s);
    // A draft that answers late never opens over the link he tapped after it.
    hold = name => name.endsWith('/api/draft');
    await chat(); await press(link('Open the draft')); await p.waitForTimeout(700);
    await chat(); await tap(mail.subject); await p.waitForTimeout(3000); s = await look();
    ok(!s.open && s.view === 'reader', `${tag}: a slow draft does not open over a later link`, s);
    hold = null;
    await chat(); await tap('Open the draft');
    // A link tapped while the draft is being sent waits: nothing is opened that the finished send would close.
    hold = name => name.endsWith('/api/send');
    await frame().locator('.wm-composer button', {hasText: /^Send$/}).click(); await p.waitForTimeout(300);
    await chat(); await press(link('Drafts')); await p.waitForTimeout(700); s = await look();
    ok(s.open && /Save or close this mail/.test(s.note), `${tag}: a link waits for a mail on its way`, s);
    hold = null; await p.waitForTimeout(6000); s = await look();
    ok(!s.open, `${tag}: Send sends it`, s);
    await chat(); await press(link('Open the draft')); await p.waitForTimeout(1800); s = await look();
    ok(!s.open && s.folder === 'drafts' && /not in Drafts any more/.test(s.toast), `${tag}: a draft that was sent says so and shows Drafts`, s);
    ok(!errs.length, `${tag}: no page errors`, errs.slice(0, 3));
  } catch (e) { fails.push(`${tag}: ${e.message}`); await shot('failed'); }
  finally { await ctx.close(); mail.stop(); }
}
(async () => {
  const browser = await chromium.launch();
  await run(browser, true, 393, 852);
  await run(browser, false, 1440, 900);
  await run(browser, false, 900, 800);
  await browser.close();
  for (const s of seen) console.log('ok  ', s);
  for (const f of fails) console.log('FAIL', f);
  process.exit(fails.length ? 1 : 0);
})();
