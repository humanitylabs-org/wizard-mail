// wizard-ux issue 2544 (Wizard's switch wizard/app-frame, off by default): in Wizard's one app frame Mail's Search and
// Write are in Wizard's header, on the places Agents' Search and Filter use, and the phone's bottom bar shows only the
// search field Search opens. Runs the real Wizard phone shell (SHELL_DIR = a wizard-ux checkout that has the switch) with
// Mail's web/ at /wizard-mail/ over a stand-in API, inside Playwright (no ports), at 393 and 320 px with a 0 and a 34 px
// bottom safe area; with the switch off Mail's bottom bar (Write, Search, Refresh) is back. Exit 0 holds, 1 broken,
// 77 cannot run (no Playwright, or a Wizard without the switch).
const {createRequire} = require('module');
const fs = require('fs'), path = require('path');
let chromium; try { ({chromium} = createRequire((process.env.NODE_PATH || __dirname) + '/')('playwright')); } catch (e) { console.log('no playwright'); process.exit(77); }
const SHELL = process.env.SHELL_DIR ? path.resolve(process.env.SHELL_DIR, 'web') : '';
if (!SHELL || !fs.existsSync(path.join(SHELL, 'tweaks/wizard/app-frame/tweak.css'))) { console.log('SHELL_DIR has no wizard/app-frame'); process.exit(77); }
const STATIC = path.resolve(__dirname, '..', 'web');
const TYPES = {'.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json'};
const APP = {id: 'wizard-mail', name: 'Mail', url: '/wizard-mail/', source: 'apps.json'};
const fails = [], seen = [];
const ok = (cond, what, detail) => (cond ? seen : fails).push(what + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
const same = (a, b) => !!a && !!b && ['x', 'y', 'w', 'h'].every(k => Math.abs(a[k] - b[k]) <= 1);
const serveFile = (route, file) => fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file)}) : route.fulfill({status: 404, body: ''});
async function mail(route, rel) {
  const json = b => route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(b)});
  if (rel === 'api/accounts') return json({sources: [{id: 'imap', name: 'Email', accounts: [{key: 'a1', label: 'Demo', email: 'demo@example.com', mail: true, status: 'active'}]}], needs_attention: []});
  if (rel.startsWith('api/messages')) return json({messages: [{id: 'm1', account: 'a1', from: 'Ana Lima <ana@example.com>', subject: 'Dinner on Friday', snippet: 'Are we still on?', date: new Date().toISOString(), unread: true}]});
  if (rel.startsWith('api/')) return json({items: [], messages: [], drafts: []});
  return serveFile(route, path.join(STATIC, rel || 'index.html'));
}
const rr = 'e => { const r = e.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height}; }';
async function run(browser, w, safe, on) {
  const tag = `${w}px safe=${safe} switch=${on ? 'on' : 'off'}`;
  const ctx = await browser.newContext({viewport: {width: w, height: 852}, isMobile: true, hasTouch: true, deviceScaleFactor: 1});
  await ctx.addInitScript(([on, app]) => {
    if (window !== top) return;
    localStorage.setItem('wos.coached', 'true'); localStorage.setItem('wos.tour.done', '1'); localStorage.setItem('wux.apps.v1', JSON.stringify([app]));
    if (on) localStorage.setItem('wos.skin-tweaks.v1', JSON.stringify({version: 1, preset: 'none', off: {}, mix: {'wizard/app-frame': true}}));
  }, [on, APP]);
  await ctx.route('https://x.test/**', async route => {
    const pn = decodeURIComponent(new URL(route.request().url()).pathname);
    if (pn.startsWith('/wizard-os-home/')) return serveFile(route, path.join(SHELL, pn.slice(16) || 'index.html'));
    if (pn.startsWith('/wizard-mail/')) return mail(route, pn.slice(13));
    const j = (b, s = 200) => route.fulfill({status: s, contentType: 'application/json', body: JSON.stringify(b)});
    if (pn === '/wizard/v1/apps') return j({apps: [APP]});
    if (pn === '/wizard/hermes/api/sessions') return j({sessions: []});
    return j({}, route.request().method() === 'GET' ? 404 : 403);
  });
  const p = await ctx.newPage(), errs = [];
  if (safe) await (await ctx.newCDPSession(p)).send('Emulation.setSafeAreaInsetsOverride', {insets: {top: 0, left: 0, right: 0, bottom: safe}});
  p.on('pageerror', e => errs.push(e.message));
  await p.goto('https://x.test/wizard-os-home/index.html?phone');
  await p.waitForFunction(() => !!window.__wos, null, {timeout: 30000});
  await p.waitForTimeout(3500);
  await p.locator('[data-sec=chats]').first().click(); await p.waitForTimeout(1200);
  const A = await p.evaluate(`(() => { const rr = ${rr}; const vis = e => e && e.getBoundingClientRect().width > 0;
    const head = [...document.querySelectorAll('.ch-list > .ch-top.ch-tbar')].find(vis), t = head && (head.querySelector('.ch-tbar-t span') || head.querySelector('.ch-tbar-t'));
    const b = head ? [...head.querySelectorAll('.ch-tbar-b')].filter(vis) : [];
    return head ? {head: rr(head), title: rr(t), font: getComputedStyle(t).font, left: b[0] && rr(b[0]), right: b[1] && rr(b[1]), tabs: rr([...document.querySelectorAll('.ch-pbar')].find(vis))} : null; })()`);
  ok(!!A, `${tag}: Agents header measured`);
  await p.evaluate(() => { const a = window.WizCore?.apps?.('phone')?.APP?.['wizard-mail']; if (a) window.__wos.openApp(a); });
  let frame = null;
  for (let i = 0; i < 40 && !frame; i++) { await p.waitForTimeout(400); frame = p.frames().find(f => f.url().includes('/wizard-mail/')); }
  await p.waitForTimeout(3000);
  const S = await p.evaluate(`(() => { const rr = ${rr}; const vis = e => e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none';
    const win = [...document.querySelectorAll('.win.app-frame')].filter(vis).pop(); if (!win) return null;
    const head = win.querySelector(':scope > .wbar'), t = head && head.querySelector('.wt, .t');
    const tool = id => { const b = head && head.querySelector('[data-tool=' + id + ']'); return vis(b) ? rr(b) : null; };
    return {head: vis(head) ? rr(head) : null, title: t ? rr(t) : null, font: t ? getComputedStyle(t).font : '', search: tool('search'), write: tool('write')}; })()`);
  const M = frame ? await frame.evaluate(() => { const b = document.querySelector('.wm-bbar'); return {framed: document.documentElement.hasAttribute('data-wz-frame'), bbar: !!b && b.getBoundingClientRect().height > 0 && getComputedStyle(b).display !== 'none'}; }) : null;
  ok(!!S && !!M, `${tag}: Mail window and page measured`, {S, M});
  if (S && M && A) {
    if (on) {
      ok(M.framed, `${tag}: Mail is told it sits in Wizard's frame`);
      ok(same(S.head, A.head), `${tag}: header rectangle = Agents'`, {A: A.head, M: S.head});
      ok(S.title && Math.abs(S.title.x - A.title.x) <= 1 && Math.abs(S.title.y + S.title.h - (A.title.y + A.title.h)) <= 1 && S.font === A.font, `${tag}: title origin, baseline and type = Agents'`, {A: [A.title, A.font], M: [S.title, S.font]});
      ok(same(S.search, A.left), `${tag}: Search on Agents' Search`, {A: A.left, M: S.search});
      ok(same(S.write, A.right), `${tag}: Write on Agents' Filter place`, {A: A.right, M: S.write});
      ok(!M.bbar, `${tag}: no bottom bar of Mail's own`);
      if (w === 393 && safe === 0) {
        await p.locator('.wbar [data-tool=search]').first().click(); await p.waitForTimeout(600);
        const field = await frame.evaluate(() => { const f = document.querySelector('.wm-bsearch'); return !!f && !f.hidden && f.getBoundingClientRect().height > 0 && document.activeElement === f.q; });
        ok(field, `${tag}: Search in Wizard's header opens Mail's search field with the cursor in it`);
      }
    } else ok(!M.framed && M.bbar && !S.search, `${tag}: switch off, Mail's own bottom bar as before`, {M, S});
  }
  ok(!errs.length, `${tag}: no page errors`, errs.slice(0, 3));
  await ctx.close();
}
// wizard-ux issue 2648 (Wizard's switch wizard/standalone-app-bottom-navigation, off by default): Mail opened from its own
// home-screen icon (index.html?app-session=wizard-mail). On: Inbox · Sent (orb) Filter · AI Chats are Wizard's
// bottom bar, Mail's folder chips and its own bottom bar are gone (Search and Write in Wizard's header), a tap on Sent
// opens Sent in Mail. Off: Mail's own bottom bar and chips, no bar from Wizard. Skipped with a Wizard without the switch.
async function standalone(browser, w, on) {
  const tag = `own icon ${w}px switch=${on ? 'on' : 'off'}`;
  const ctx = await browser.newContext({viewport: {width: w, height: 852}, isMobile: true, hasTouch: true, deviceScaleFactor: 1});
  await ctx.addInitScript(([on, app]) => {
    if (window !== top) return;
    localStorage.setItem('wos.coached', 'true'); localStorage.setItem('wos.tour.done', '1'); localStorage.setItem('wux.apps.v1', JSON.stringify([app]));
    localStorage.setItem('wos.skin-tweaks.v1', JSON.stringify({version: 1, preset: 'none', off: {}, mix: on ? {'wizard/standalone-app-bottom-navigation': true} : {}}));
    localStorage.setItem('wos.channel.v1', 'latest'); localStorage.setItem('wos.tweaks.expect', JSON.stringify(on ? ['wizard/standalone-app-bottom-navigation'] : []));
  }, [on, APP]);
  await ctx.route('https://x.test/**', async route => {
    const pn = decodeURIComponent(new URL(route.request().url()).pathname);
    if (pn.startsWith('/wizard-os-home/')) return serveFile(route, path.join(SHELL, pn.slice(16) || 'index.html'));
    if (pn.startsWith('/wizard-mail/')) return mail(route, pn.slice(13));
    const j = (b, s = 200) => route.fulfill({status: s, contentType: 'application/json', body: JSON.stringify(b)});
    if (pn === '/wizard/v1/apps') return j({apps: [APP]});
    if (pn === '/wizard/hermes/api/sessions') return j({sessions: []});
    return j({}, route.request().method() === 'GET' ? 404 : 403);
  });
  const p = await ctx.newPage(), errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(`https://x.test/wizard-os-home/index.html?app-session=${APP.id}`, {waitUntil: 'commit'});
  await p.waitForSelector('#singleApp iframe.appframe', {timeout: 30000}); await p.waitForTimeout(6000);
  const look = () => p.evaluate(() => {
    const nav = document.querySelector('#singleApp > .wapp-nav'), d = document.querySelector('#singleApp > iframe')?.contentDocument;
    const vis = e => !!e && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().height > 0;
    const head = [...document.querySelectorAll('#singleApp > .wapp-head .wtool')].map(b => b.getAttribute('aria-label') || b.textContent.trim());
    return {items: nav ? [...nav.querySelectorAll('button')].map(b => b.dataset.tab || (b.dataset.wact === 'appchats' ? 'ai-chats' : '?')) : null, lit: nav?.querySelector('button.on')?.dataset.tab || '', head,
      chips: [...(d?.querySelectorAll('.wm-folders .wm-fchip') || [])].filter(vis).map(c => c.dataset.folder), write: vis(d?.querySelector('.wm-bbar, .wm-bottom, [data-act=compose]')), folder: d?.querySelector('.wm-fchip[aria-selected=true]')?.dataset.folder || ''};
  });
  const S = await look();
  if (on) {
    ok(JSON.stringify(S.items) === JSON.stringify(['inbox', 'sent', 'filter', 'ai-chats']), `${tag}: Inbox, Sent, Filter in Wizard's bottom bar, AI Chats last`, S);
    ok(!S.chips.length, `${tag}: Mail's folder chips are gone (Filter brings them back)`, S);
    await p.locator('#singleApp > .wapp-nav button[data-tab=filter]').click(); await p.waitForTimeout(800);
    ok((await look()).chips.includes('drafts'), `${tag}: Filter in the bar shows Mail's other folders`);
    await p.locator('#singleApp > .wapp-nav button[data-tab=filter]').click(); await p.waitForTimeout(500);
    ok(S.head.length >= 2, `${tag}: Search and Write sit in Wizard's header`, S);
    await p.locator('#singleApp > .wapp-nav button[data-tab=sent]').click(); await p.waitForTimeout(1200);
    const U = await look(); ok(U.lit === 'sent' && U.folder === 'sent', `${tag}: a tap on Sent in the bar opens Sent in Mail`, U);
  } else ok(S.items === null && S.chips.includes('inbox'), `${tag}: switch off, Mail's own chips and no bar from Wizard`, S);
  ok(!errs.length, `${tag}: no page errors`, errs.slice(0, 3));
  await ctx.close();
}
(async () => {
  const browser = await chromium.launch();
  try {
    for (const w of [393, 320]) for (const safe of [0, 34]) await run(browser, w, safe, true);
    await run(browser, 393, 0, false);
    if (fs.existsSync(path.join(SHELL, 'tweaks/wizard/standalone-app-bottom-navigation/manifest.json'))) for (const w of [412, 360]) for (const on of [true, false]) await standalone(browser, w, on);
    else console.log('skip: this Wizard has no wizard/standalone-app-bottom-navigation');
  } catch (e) { fails.push('probe ran: ' + e.message); }
  finally { await browser.close(); }
  for (const s of seen) console.log('ok  ', s);
  for (const f of fails) console.log('FAIL', f);
  process.exit(fails.length ? 1 : 0);
})();
