// wizard-mail issue 52 (Mail's switch list-redesign, off by default): sender pictures in one fixed slot, the time and
// one white unread dot in a fixed zone on the right whose place is kept on read rows too, and on a phone in Wizard's one
// app frame (wizard-ux issue 2544, Wizard's switch wizard/app-frame) Inbox / Sent / Filter in Wizard's shared tab bar
// above its phone bar. Runs the real Wizard phone shell (SHELL_DIR = a wizard-ux checkout that has WizardApp.tabs) with
// Mail's web/ at /wizard-mail/ over a stand-in API with made-up mail, inside Playwright (no ports): 320, 393 and 412 px,
// 0 and 34 px bottom safe area, Nebula and Grove; then Mail on its own at desktop widths; then the switch off.
// Exit 0 holds, 1 broken, 77 cannot run (no Playwright, or a Wizard without WizardApp.tabs).
const {createRequire} = require('module');
const fs = require('fs'), path = require('path');
let chromium; try { ({chromium} = createRequire((process.env.NODE_PATH || __dirname) + '/')('playwright')); } catch (e) { console.log('no playwright'); process.exit(77); }
const SHELL = process.env.SHELL_DIR ? path.resolve(process.env.SHELL_DIR, 'web') : '';
if (!SHELL || !fs.existsSync(path.join(SHELL, 'tweaks/wizard/app-frame/tweak.css')) || !/tabs\.set/.test(fs.readFileSync(path.join(SHELL, 'core/app-services.js'), 'utf8'))) { console.log('SHELL_DIR has no wizard/app-frame tabs'); process.exit(77); }
const STATIC = path.resolve(__dirname, '..', 'web');
const TYPES = {'.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json'};
const APP = {id: 'wizard-mail', name: 'Mail', url: '/wizard-mail/', source: 'apps.json'};
const fails = [], seen = [];
const ok = (cond, what, detail) => (cond ? seen : fails).push(what + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
const serveFile = (route, file) => fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file)}) : route.fulfill({status: 404, body: ''});
// Made-up mail: short and long names, times of different widths, read and unread, one sender with a picture.
const PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const NAMES = ['Ana Lima', 'Ben Okafor', 'Chloé Martin', 'A very long sender name that keeps going on and on', 'Eva Stone', 'Frank Wu'];
function inbox(n) {
  const now = Date.now();
  return Array.from({length: n}, (_, i) => ({id: 'm' + i, account: 'a1', from: {name: NAMES[i % NAMES.length], email: `p${i}@example.com`, ...(i === 1 ? {avatar: PIC} : {})},
    to: [{name: 'Me', email: 'me@example.com'}], subject: i === 3 ? 'A subject line long enough to be cut off at the end of the row on a phone' : `Made-up subject ${i}`,
    snippet: 'A made-up preview line.', date: new Date(now - [5, 90, 900, 3000, 90000, 400000][i % 6] * 60000 - i * 1000).toISOString(), unread: i % 3 !== 1}));
}
function stub(on, count) {
  const state = {read: new Set()};
  return async (route, rel) => {
    const json = b => route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(b)});
    if (rel === 'api/accounts') return json({sources: [{id: 'imap', name: 'Email', accounts: [{key: 'a1', label: 'Demo', email: 'demo@example.com', mail: true, status: 'active'}]}], needs_attention: []});
    if (rel.startsWith('api/switches')) return json({contract: 'wizard.app-switches/1', switches: [{id: 'drafts-waiting', on: false}, {id: 'list-redesign', on}]});
    if (rel.startsWith('api/messages')) {
      const q = new URL('https://x.test/' + rel).searchParams;
      const f = q.get('folder');
      if (f === 'archive') return json({messages: []});
      if (f === 'sent') return json({messages: inbox(4).map(m => ({...m, unread: false, from: {name: 'Me', email: 'me@example.com'}, to: [m.from]}))});
      return json({messages: inbox(count).map(m => state.read.has(m.id) ? {...m, unread: false} : m)});
    }
    if (rel.startsWith('api/message')) { const id = new URL('https://x.test/' + rel).searchParams.get('id'); return json({message: {id, account: 'a1', from: {name: 'Ana Lima', email: 'p0@example.com'}, to: [], cc: [], subject: 'Made-up subject', date: new Date().toISOString(), text: 'Made-up text.', attachments: []}}); }
    if (rel === 'api/update') { try { const b = JSON.parse(route.request().postData() || '{}'); if (b.read) state.read.add(b.id); } catch (_) {} return json({ok: true}); }
    if (rel.startsWith('api/')) return json({items: [], messages: [], drafts: []});
    return serveFile(route, path.join(STATIC, rel || 'index.html'));
  };
}
const rr = 'e => { const r = e.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height}; }';
// What Mail's page shows: rows (picture slot, time's right edge, dot), chips, bottom bar.
const PAGE = `(() => { const rr = ${rr}; const vis = e => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none';
  const rows = [...document.querySelectorAll('.wm-list .wm-item')].map(b => { const a = b.querySelector('.wm-avatar'), t = b.querySelector('.wm-when'), d = b.querySelector('.wm-udot'), f = b.querySelector('.wm-from');
    return {id: b.dataset.id, unread: b.classList.contains('unread'), r2: b.classList.contains('wm-r2'), row: rr(b), avatar: a && vis(a) ? rr(a) : null, img: !!b.querySelector('.wm-avatar img'), glyph: !!b.querySelector('.wm-avatar svg'),
      when: t ? rr(t) : null, from: f ? rr(f) : null, dot: d ? rr(d) : null, dotColor: d ? getComputedStyle(d).backgroundColor : '', text: getComputedStyle(document.body).color}; });
  const lr = document.querySelector('.wm-list').getBoundingClientRect();
  return {rows, list: {top: lr.top, bottom: lr.bottom, pad: parseFloat(getComputedStyle(document.querySelector('.wm-list')).paddingBottom)}, folders: vis(document.querySelector('.wm-listpane > .wm-folders')), unreadChip: vis(document.querySelector('.wm-listpane > .wm-filter')),
    side: vis(document.querySelector('.wm-side')), bbar: vis(document.querySelector('.wm-bbar')), tabs: document.documentElement.hasAttribute('data-wm-tabs'), folder: document.querySelector('.wm-fchip[aria-selected=true]')?.dataset.folder || '',
    empty: !!document.querySelector('.wm-list .wz-empty'), vh: innerHeight}; })()`;
const SHELLDOCK = `(() => { const rr = ${rr}; const vis = e => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none';
  const win = [...document.querySelectorAll('.win.app-frame')].filter(vis).pop(); if (!win) return null;
  const head = win.querySelector(':scope > .wbar'), t = head && head.querySelector('.wt, .t'), bar = win.querySelector(':scope > .wapp-tabs > .ch-pbar');
  const nav = [...document.querySelectorAll('.pbar, .phone-bar, #phoneBar, .wos-pbar, nav.pnav')].filter(vis)[0];
  return {title: t ? t.textContent.trim() : '', titleIcon: !!(t && t.querySelector('img, svg')) || !!(t && t.previousElementSibling && /^(IMG|SVG)$/i.test(t.previousElementSibling.tagName)), bar: vis(bar) ? rr(bar) : null,
    tabs: bar ? [...bar.querySelectorAll('button')].map(b => ({id: b.dataset.tab, label: b.textContent.trim(), on: b.classList.contains('on')})) : [], win: rr(win), nav: nav ? rr(nav) : null}; })()`;
function rowsAligned(tag, M) {
  const rows = M.rows.filter(r => r.r2);
  ok(rows.length === M.rows.length && rows.length > 0, `${tag}: every row is the new row`, {rows: M.rows.length, r2: rows.length});
  const rights = rows.filter(r => r.when).map(r => r.when.x + r.when.w);
  ok(rights.length && Math.max(...rights) - Math.min(...rights) <= 1, `${tag}: every time ends at one x (within 1 px), read and unread`, {min: Math.min(...rights), max: Math.max(...rights)});
  const ax = rows.map(r => r.avatar && r.avatar.x), aw = rows.map(r => r.avatar && r.avatar.w);
  ok(rows.every(r => r.avatar) && Math.max(...ax) - Math.min(...ax) <= 1 && aw.every(w => Math.abs(w - 40) <= 1), `${tag}: a 40 px picture slot at one x on every row`, {ax: [Math.min(...ax), Math.max(...ax)], aw: [...new Set(aw)]});
  ok(rows.every(r => !r.glyph), `${tag}: no platform glyph on any picture`);
  ok(rows.every(r => r.dot && Math.abs(r.dot.w - 8) <= 1 && r.dot.x >= r.when.x + r.when.w), `${tag}: the dot place is kept on every row, right of the time`, rows.slice(0, 2).map(r => [r.dot, r.when]));
  ok(rows.every(r => r.unread ? r.dotColor === r.text : /rgba\(0, 0, 0, 0\)|transparent/.test(r.dotColor)), `${tag}: the dot shows (text colour) on unread rows only`, rows.slice(0, 3).map(r => [r.unread, r.dotColor, r.text]));
  ok(rows.every(r => r.from.x + r.from.w <= r.when.x + 0.5 && r.when.x + r.when.w <= r.row.x + r.row.w), `${tag}: name, time and dot do not overlap or spill out`);
}
async function phone(browser, w, safe, skin, on, count = 6) {
  const tag = `${w}px safe=${safe} ${skin} switch=${on ? 'on' : 'off'} rows=${count}`;
  const ctx = await browser.newContext({viewport: {width: w, height: 852}, isMobile: true, hasTouch: true, deviceScaleFactor: 1});
  await ctx.addInitScript(([app, skin]) => {
    if (window !== top) return;
    localStorage.setItem('wos.coached', 'true'); localStorage.setItem('wos.tour.done', '1'); localStorage.setItem('wux.apps.v1', JSON.stringify([app]));
    localStorage.setItem('wos.skin', skin);
    localStorage.setItem('wos.skin-tweaks.v1', JSON.stringify({version: 1, preset: 'none', off: {}, mix: {'wizard/app-frame': true}}));
  }, [APP, skin]);
  const mail = stub(on, count);
  await ctx.route('https://x.test/**', async route => {
    const pn = decodeURIComponent(new URL(route.request().url()).pathname), rel = route.request().url().split('/wizard-mail/')[1];
    if (pn.startsWith('/wizard-os-home/')) return serveFile(route, path.join(SHELL, pn.slice(16) || 'index.html'));
    if (pn.startsWith('/wizard-mail/')) return mail(route, decodeURIComponent(rel || ''));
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
  await p.waitForTimeout(3000);
  await p.locator('[data-sec=chats]').first().click(); await p.waitForTimeout(1000);
  const agents = await p.evaluate(`(() => { const rr = ${rr}; const b = [...document.querySelectorAll('.ch-pbar')].find(e => e.getBoundingClientRect().width > 0); return b ? rr(b) : null; })()`);
  const skinNow = await p.evaluate(() => document.documentElement.dataset.skin || '');
  await p.evaluate(() => { const a = window.WizCore?.apps?.('phone')?.APP?.['wizard-mail']; if (a) window.__wos.openApp(a); });
  let frame = null;
  for (let i = 0; i < 40 && !frame; i++) { await p.waitForTimeout(400); frame = p.frames().find(f => f.url().includes('/wizard-mail/')); }
  await p.waitForTimeout(3000);
  if (!frame) { ok(false, `${tag}: Mail opened`); await ctx.close(); return; }
  const S = await p.evaluate(SHELLDOCK), M = await frame.evaluate(PAGE);
  ok(skinNow === skin, `${tag}: skin is ${skin}`, skinNow);
  ok(S && S.title === 'Mail' && !S.titleIcon, `${tag}: one shell title, the word Mail, no icon`, S && [S.title, S.titleIcon]);
  if (!on) {
    ok(!S.bar && !M.tabs && M.folders && M.rows.every(r => !r.r2), `${tag}: switch off, Mail's own chips and rows as before, no tabs`, {bar: S.bar, tabs: M.tabs, folders: M.folders});
  } else {
    ok(!!S.bar && JSON.stringify(S.tabs.map(t => [t.id, t.label, t.on])) === JSON.stringify([['inbox', 'Inbox', true], ['sent', 'Sent', false], ['filter', 'Filter', false]]), `${tag}: Wizard's tab bar shows Inbox (selected) · Sent · Filter`, S.tabs);
    ok(agents && S.bar && Math.abs(S.bar.y - agents.y) <= 1 && Math.abs(S.bar.h - agents.h) <= 1 && Math.abs(S.bar.x + S.bar.w - (agents.x + agents.w)) <= 1, `${tag}: the tab bar sits where Agents' Inbox · Sent bar does`, {agents, mail: S.bar});
    ok(!M.folders && !M.unreadChip && !M.bbar, `${tag}: no bar or chips of Mail's own`, {folders: M.folders, unread: M.unreadChip, bbar: M.bbar});
    rowsAligned(tag, M);
    const pic = M.rows.find(r => r.id === 'm1');
    ok(pic && pic.img && M.rows.filter(r => r.img).length === 1, `${tag}: the sender with a picture shows it, the others their initial in the same slot`);
    // the newest row (bottom of the phone list) is above Wizard's tab bar once scrolled to the end
    const newest = M.rows.reduce((a, r) => (r.row.y > a.row.y ? r : a), M.rows[0]);
    const off = await p.evaluate(() => { const f = [...document.querySelectorAll('.win.app-frame iframe')].pop(); return f ? f.getBoundingClientRect().y : 0; });
    ok(newest.row.y + newest.row.h + off <= S.bar.y + 0.5, `${tag}: the newest mail is not under the tab bar`, {rowBottom: newest.row.y + newest.row.h + off, bar: S.bar.y});
    // toggling unread does not move its time: open the newest unread mail (marks it read), go back, measure again
    const target = M.rows.filter(r => r.unread).pop();
    if (w === 393 && target) {
      const before = target.when.x + target.when.w;
      await frame.locator(`.wm-item[data-id="${target.id}"]`).click(); await p.waitForTimeout(1200);
      const read = await frame.evaluate(id => !document.querySelector(`.wm-item[data-id="${id}"]`).classList.contains('unread'), target.id);
      await frame.locator('.wm-back').first().click().catch(() => {}); await p.waitForTimeout(800);
      const M2 = await frame.evaluate(PAGE), t2 = M2.rows.find(r => r.id === target.id);
      ok(read && t2 && !t2.unread && Math.abs(t2.when.x + t2.when.w - before) <= 1, `${tag}: reading a mail drops its dot and leaves its time where it was`, {before, after: t2 && t2.when.x + t2.when.w});
      const S2 = await p.evaluate(SHELLDOCK);
      ok(S2 && S2.bar, `${tag}: tabs come back after the reader closes`);
    }
    if (w === 412 && safe === 0 && count === 6) {
      await p.locator('.wapp-tabs [data-tab=sent]').click(); await p.waitForTimeout(1500);
      let s = await p.evaluate(SHELLDOCK), m = await frame.evaluate(PAGE);
      ok(s.tabs.find(t => t.id === 'sent').on && !s.tabs.find(t => t.id === 'inbox').on && m.folder === 'sent', `${tag}: Sent tab opens Sent and is selected`, s.tabs);
      rowsAligned(tag + ' Sent', m);
      await p.locator('.wapp-tabs [data-tab=filter]').click(); await p.waitForTimeout(600);
      m = await frame.evaluate(PAGE);
      ok(m.folders, `${tag}: Filter shows Mail's own folder chips`);
      await frame.locator('.wm-fchip[data-folder=archive]').click(); await p.waitForTimeout(1500);
      s = await p.evaluate(SHELLDOCK); m = await frame.evaluate(PAGE);
      ok(m.folder === 'archive' && m.empty && s.tabs.find(t => t.id === 'filter').on && !s.tabs.find(t => t.id === 'inbox').on, `${tag}: picking Archive under Filter shows the empty Archive with Filter selected`, s.tabs);
      await p.locator('.wapp-tabs [data-tab=inbox]').click(); await p.waitForTimeout(1500);
      s = await p.evaluate(SHELLDOCK); m = await frame.evaluate(PAGE);
      ok(m.folder === 'inbox' && !m.folders && s.tabs.find(t => t.id === 'inbox').on, `${tag}: Inbox tab goes back to the Inbox and folds the chips away`);
    }
  }
  ok(!errs.length, `${tag}: no page errors`, errs.slice(0, 3));
  await ctx.close();
}
// Desktop: Wizard draws no app tabs there, so Mail keeps its one navigation (side list, or folder chips in a mid-size
// window) and the same rows.
async function desktop(browser, w, on) {
  const tag = `desktop ${w}px switch=${on ? 'on' : 'off'}`;
  const ctx = await browser.newContext({viewport: {width: w, height: 800}});
  const mail = stub(on, 30);
  await ctx.route('https://x.test/**', route => { const rel = route.request().url().split('/wizard-mail/')[1]; return rel !== undefined ? mail(route, decodeURIComponent(rel)) : route.fulfill({status: 404, body: ''}); });
  const p = await ctx.newPage(), errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto('https://x.test/wizard-mail/'); await p.waitForTimeout(2500);
  const M = await p.evaluate(PAGE);
  if (on) {
    rowsAligned(tag, M);
    ok(!M.tabs && !M.bbar && (M.side ? !M.folders : M.folders), `${tag}: one navigation of Mail's own, no second bar`, {side: M.side, folders: M.folders});
  } else ok(M.rows.every(r => !r.r2), `${tag}: switch off, rows as before`);
  ok(!errs.length, `${tag}: no page errors`, errs.slice(0, 3));
  await ctx.close();
}
(async () => {
  const browser = await chromium.launch();
  try {
    const quick = process.env.QUICK === '1';  // one phone setup, for a fast local run
    for (const skin of quick ? ['nebula'] : ['nebula', 'grove']) for (const w of quick ? [393] : [320, 393, 412]) for (const safe of quick ? [0] : [0, 34]) await phone(browser, w, safe, skin, true);
    if (!quick) await phone(browser, 393, 34, 'nebula', true, 40);   // a long list
    await phone(browser, 412, 0, 'nebula', !quick ? false : true);
    if (quick) await phone(browser, 412, 0, 'nebula', false);
    for (const w of [1280, 900]) await desktop(browser, w, true);
    await desktop(browser, 1280, false);
  } catch (e) { fails.push('probe ran: ' + e.message); }
  finally { await browser.close(); }
  for (const s of seen) console.log('ok  ', s);
  for (const f of fails) console.log('FAIL', f);
  process.exit(fails.length ? 1 : 0);
})();
