// wizard-mail issue 82 (switch compact-reader): on a phone the message comes right after one compact header, and Reply,
// Archive and More are the one bar. Runs the real Wizard phone shell (SHELL_DIR = a wizard-ux checkout) with Mail's web/
// over a stand-in API with made-up mail, inside Playwright (no ports): 320, 393 and 412 px with a 0 and a 34 px safe area,
// larger text and rotation, then Mail on its own at desktop widths, where the split view must be the same on and off.
// SHOTS=<dir> saves pictures; SWITCH=0 runs only the off picture; QUICK=1 one phone. Exit 0 holds, 1 broken, 77 cannot run.
const {createRequire} = require('module');
const fs = require('fs'), path = require('path');
let chromium; try { ({chromium} = createRequire((process.env.NODE_PATH || __dirname) + '/')('playwright')); } catch (e) { console.log('no playwright'); process.exit(77); }
const SHELL = process.env.SHELL_DIR ? path.resolve(process.env.SHELL_DIR, 'web') : '';
if (!SHELL || !fs.existsSync(path.join(SHELL, 'index.html'))) { console.log('SHELL_DIR is not a wizard-ux checkout'); process.exit(77); }
const STATIC = path.resolve(__dirname, '..', 'web');
const TYPES = {'.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2'};
const APP = {id: 'wizard-mail', name: 'Mail', url: '/wizard-mail/', source: 'apps.json'};
const fails = [], seen = [];
const ok = (cond, what, detail) => (cond ? seen : fails).push(what + (!cond && detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
const serveFile = (route, file) => fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file)}) : route.fulfill({status: 404, body: ''});
const shot = async (p, name) => { if (process.env.SHOTS) await p.screenshot({path: path.join(process.env.SHOTS, name + '.png')}); };

const NOW = Date.now(), ME = {name: 'Me', email: 'demo@example.com'};
const LONG = {name: 'The Extraordinarily Long Newsletter Department of the River District', email: 'a.very.long.address.that.does.not.fit.on.one.line@newsletters.river-district.example'};
const crowd = n => Array.from({length: n}, (_, i) => ({name: `Guest Number ${i}`, email: `guest.number.${i}@example.com`}));
const PARA = '<p>The last week of December needs a different kind of plan. Start with what has to happen, then leave room for a slower day.</p>';
const SPECIAL = {
  m29: {from: {name: 'The Monday Brief', email: 'brief@themonday.example'}, subject: 'A smaller to-do list for a shorter week', html: `<h2>A smaller to-do list</h2>${PARA.repeat(14)}<p id="end">The end.</p>`, blocked: true, unread: true},
  m28: {from: LONG, subject: 'A very long subject that keeps going, because the person who wrote it wanted to say everything before the message even starts', to: [ME, ...crowd(12)], cc: crowd(3), text: 'Made-up text.\n'.repeat(60) + 'The end.'},
  m27: {from: {name: 'Wide Letters', email: 'wide@letters.example'}, subject: 'Wide', html: `<div style="position:relative;width:640px;height:900px"><div style="position:absolute;left:24px;width:280px">Pinned on the left</div><div style="position:absolute;left:330px;width:290px">Pinned on the right</div></div>`},
};
function stub(on) {
  const flags = {}, state = {on, updates: [], images: []};
  const rows = () => Array.from({length: 30}, (_, i) => { const s = SPECIAL['m' + i] || {}; return {id: 'm' + i, account: 'a1', from: s.from || {name: 'Maya Chen', email: 'maya@example.com'}, to: s.to || [ME], subject: s.subject || `Made-up subject ${i}`,
    snippet: '', date: new Date(NOW - (30 - i) * 60000).toISOString(), unread: flags['m' + i] ?? !!s.unread}; }).reverse();
  const handler = async (route, rel) => {
    const json = b => route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(b)});
    const q = new URL('https://x.test/' + rel).searchParams;
    if (rel === 'api/accounts') return json({sources: [{id: 'google', name: 'Google', accounts: [{key: 'a1', label: 'Demo', email: ME.email, mail: true, status: 'active'}]}], needs_attention: []});
    if (rel.startsWith('api/switches')) return json({contract: 'wizard.app-switches/1', switches: [{id: 'soft-rows', on: true}, {id: 'compact-reader', on: state.on}]});
    if (rel.startsWith('api/messages')) return json({messages: rows()});
    if (rel.startsWith('api/message')) {
      const id = q.get('id'), s = SPECIAL[id] || {}, images = q.get('images') === '1';
      state.images.push([id, images]);
      return json({message: {...rows().find(x => x.id === id), cc: s.cc || [], account_email: ME.email, body_text: s.text || 'Made-up text.'}, html: s.html || '', images_blocked: s.blocked ? 2 : 0, images_shown: images,
        context: {id: 'mail-' + id, title: 'Mail', message: 'Made-up mail'}});
    }
    if (rel === 'api/update') { const b = JSON.parse(route.request().postData() || '{}'); state.updates.push(b); if ('read' in b) flags[b.id] = !b.read; return json({ok: true}); }
    if (rel.startsWith('api/')) return json({items: [], messages: [], drafts: []});
    return serveFile(route, path.join(STATIC, rel || 'index.html'));
  };
  return Object.assign(handler, {state});
}
// What a person sees of the open mail: only parts that are drawn, in window pixels.
const LOOK = `(() => { const q = s => [...document.querySelectorAll('.wm-reader ' + s)].filter(e => e.getClientRects().length), r = s => { const e = q(s)[0]; if (!e) return null; const b = e.getBoundingClientRect(); return {top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height}; };
  const rd = document.querySelector('.wm-reader'), body = r('.wm-framebox') || r('.wm-text'), b = q('.wm-rsum b')[0];
  return {back: r('.wm-back'), subject: r('.wm-rsubj'), row: r('.wm-rsum'), head: r('.wm-rhead'), pics: r('.wm-picline'), details: r('.wm-rdetails'), body, bar: r('.wm-rbb'), time: r('.wm-rsum time'), name: b && {w: b.clientWidth, h: b.offsetHeight},
    cells: q('.wm-rbb .wm-bcell').map(e => e.textContent), cut: q('.wm-rbb span, .wm-rsubj').some(e => e.scrollWidth > e.clientWidth + 1), buttons: q('button').map(e => e.textContent), text: q('.wm-rhead')[0]?.innerText || '',
    side: rd.scrollWidth - rd.clientWidth, win: innerHeight, scroll: rd.scrollTop, small: q('button').filter(e => e.getBoundingClientRect().height < 43.5).map(e => e.className)}; })()`;
const row = (f, id) => f.locator(`.wm-item[data-id="${id}"]`);
// A row under Wizard's own tab bar is scrolled clear first, as a person would.
async function open(f, p, id) { await row(f, id).evaluate(e => { if (e.getBoundingClientRect().bottom > innerHeight - 70) e.scrollIntoView({block: 'center'}); }); await row(f, id).tap(); await f.waitForSelector('.wm-rhead'); await p.waitForTimeout(600); return f.evaluate(LOOK); }
async function back(f, p) { await f.locator('.wm-back:visible').tap(); await f.waitForSelector('.wm[data-view="list"]'); await p.waitForTimeout(500); }
async function more(f, p) { await f.locator('.wm-bcell:visible', {hasText: 'More'}).tap(); await f.waitForSelector('dialog.wm-sheet[open]'); await p.waitForTimeout(350); return f.locator('dialog.wm-sheet .wz-row b').allTextContents(); }
const pick = (f, label) => f.locator('dialog.wm-sheet .wz-row', {hasText: label}).tap();

function header(tag, l, pics) {
  ok(l.back && l.back.bottom <= l.subject.top && l.subject.bottom <= l.row.top + 1, `${tag}: Back, subject, sender row, in that order`, l);
  ok(l.row.h <= 56 && l.time.right <= l.row.right + 1 && l.name.w > 40, `${tag}: the sender row is one line`, [l.row, l.name, l.time]);
  ok(!l.details && !!l.pics === pics && l.body.top - (l.pics || l.head).bottom <= 14, `${tag}: the message starts right after the header`, [l.head, l.pics, l.body]);
  ok(!l.cut && l.side <= 0, `${tag}: nothing cut off, no sideways scroll`, [l.cut, l.side]);
  ok(Math.abs(l.bar.bottom - l.win) < 1 && l.bar.h <= 70, `${tag}: the bar sits at the bottom of Mail`, [l.bar, l.win]);
  ok(!l.small.length, `${tag}: every control is thumb-sized`, l.small);
}
async function shell(browser, {w, h = 852, safe = 0, skin = 'nebula', on = true}) {
  const ctx = await browser.newContext({viewport: {width: w, height: h}, isMobile: true, hasTouch: true, deviceScaleFactor: process.env.SHOTS ? 2 : 1});
  await ctx.addInitScript(([app, skin]) => {
    if (window !== top) return;
    localStorage.setItem('wos.coached', 'true'); localStorage.setItem('wos.tour.done', '1'); localStorage.setItem('wux.apps.v1', JSON.stringify([app])); localStorage.setItem('wos.skin', skin);
    localStorage.setItem('wos.skin-tweaks.v1', JSON.stringify({version: 1, preset: 'none', off: {}, mix: {'wizard/app-frame': true}}));
  }, [APP, skin]);
  const mail = stub(on);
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
  p.on('pageerror', e => errs.push(e.message));
  if (safe) await (await ctx.newCDPSession(p)).send('Emulation.setSafeAreaInsetsOverride', {insets: {bottom: safe, bottomMax: safe}});
  await p.goto('https://x.test/wizard-os-home/index.html?phone');
  await p.waitForFunction(() => !!window.__wos, null, {timeout: 30000}); await p.waitForTimeout(2500);
  await p.evaluate(() => { const a = window.WizCore?.apps?.('phone')?.APP?.['wizard-mail']; if (a) window.__wos.openApp(a); });
  let f = null;
  for (let i = 0; i < 40 && !f; i++) { await p.waitForTimeout(400); f = p.frames().find(x => x.url().includes('/wizard-mail/')); }
  await f.waitForSelector('.wm-item'); await p.waitForTimeout(7000);  // the shell's coach tip lies over Back until then
  return {ctx, p, f, mail, errs};
}
async function phone(browser, opt) {
  const tag = `${opt.w}px safe ${opt.safe || 0} ${opt.skin || 'nebula'}`, name = `phone-${opt.w}-${opt.safe || 0}-${opt.skin || 'nebula'}`;
  const {ctx, p, f, mail, errs} = await shell(browser, opt), last = mail.state.updates;
  // The newsletter with hidden pictures.
  let l = await open(f, p, 'm29');
  await shot(p, name + (opt.on === false ? '-off' : '-on'));
  if (opt.on === false) { ok(!l.row && !l.pics && l.cells.join() === 'Reply,Archive,Delete' && l.buttons.includes('Reply all'), `${tag}: switched off, the reader is as it was`, l); console.log('off: message starts at', l.body.top); await ctx.close(); return; }
  console.log(tag, 'message starts at', l.body.top, 'of', l.win);
  header(tag, l, true);
  ok(l.cells.join() === 'Reply,Archive,More' && !['Reply all', 'Forward', 'Mark unread', 'Reply in chat', 'Delete'].some(x => l.buttons.includes(x)), `${tag}: Reply, Archive and More, and no second copy`, l.buttons);
  ok(!l.text.includes('brief@') && l.pics.h <= 46, `${tag}: the address waits in the details, pictures take one line`, [l.text, l.pics]);
  ok(await f.evaluate(() => getComputedStyle(document.querySelector('.wm-rsum .wz-tile')).backgroundColor === getComputedStyle(document.querySelector('.wm-item[data-id="m29"] .wz-tile')).backgroundColor), `${tag}: the initial has the inbox's colour`);
  await f.locator('.wm-pichid').tap(); ok(await f.locator('.wm-picwhy').isVisible() && (await f.locator('.wm-picwhy').textContent()).includes('can\'t see that you opened this'), `${tag}: the privacy explanation opens`);
  await f.locator('.wm-pichid').tap(); ok(!await f.locator('.wm-picwhy').isVisible(), `${tag}: and closes`);
  ok(mail.state.images.every(x => !x[1]), `${tag}: pictures stay blocked until asked`, mail.state.images);
  // The last line of the mail can be scrolled clear of the bar.
  const end = await f.evaluate(() => { const r = document.querySelector('.wm-reader'); r.scrollTop = r.scrollHeight; const fr = document.querySelector('.wm-frame'); return {end: fr.getBoundingClientRect().top + fr.contentDocument.getElementById('end').getBoundingClientRect().bottom, bar: document.querySelector('.wm-rbb').getBoundingClientRect().top, back: document.querySelector('.wm-back').getBoundingClientRect().top}; });
  ok(end.end <= end.bar && end.back >= 0, `${tag}: the bar never covers the end of the message, Back stays`, end);
  await f.evaluate(() => { document.querySelector('.wm-reader').scrollTop = 0; });
  await f.locator('.wm-picshow').tap(); await p.waitForTimeout(600); l = await f.evaluate(LOOK);
  ok(mail.state.images.at(-1)[1] === true && !l.pics && l.body.top - l.head.bottom <= 14, `${tag}: Show pictures shows them and its line goes`, l);
  await back(f, p);
  // Long everything.
  l = await open(f, p, 'm28'); await shot(p, name + '-long'); header(tag + ' long', l, false);
  await f.locator('.wm-rsum').tap(); l = await f.evaluate(LOOK);
  ok(l.details && l.side <= 0 && ['From', LONG.email, 'To', 'guest.number.11@example.com', 'Cc', 'Date', 'Account', ME.email].every(x => l.text.includes(x)), `${tag}: details show every address, the date and the account`, [l.side, l.text]);
  await shot(p, name + '-details');
  await f.locator('.wm-rsum').tap(); ok(!(await f.evaluate(LOOK)).details, `${tag}: details close`);
  ok((await more(f, p)).join() === 'Reply all,Forward,Mark unread,Reply in chat,Delete', `${tag}: More holds the rest`); await shot(p, name + '-more');
  await f.locator('dialog.wm-sheet .wz-sheet-x').tap(); await p.waitForTimeout(300); ok(!await f.locator('dialog.wm-sheet[open]').count(), `${tag}: More closes with ×`);
  await more(f, p); await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  ok(!await f.locator('dialog.wm-sheet[open]').count() && await f.evaluate(() => document.querySelector('.wm').dataset.view === 'reader' && document.activeElement.textContent === 'More'), `${tag}: Escape closes More only, focus goes back to it`);
  await more(f, p); await pick(f, 'Reply all'); await f.waitForSelector('.wm-composer[open]');
  ok((await f.locator('.wm-composer [aria-label="Cc"]').inputValue()).split(',').length === 15, `${tag}: Reply all has everyone else`);
  await p.waitForTimeout(400); ok(await f.locator('.wm-composer[open] .wz-sheet-x').isVisible(), `${tag}: the reply opened from More has its ×`);
  await p.evaluate(() => history.back()); await p.waitForTimeout(700);  // the phone's own Back: the reply closes, the mail stays
  ok(!await f.locator('dialog[open]').count() && await f.evaluate(() => document.querySelector('.wm').dataset.view) === 'reader', `${tag}: Back closes the reply, not the mail`);
  await back(f, p);
  // Opened from the middle of the list: the list keeps its place.
  const place = () => f.evaluate(() => document.querySelector('.wm-list').scrollTop);
  await row(f, 'm15').evaluate(e => e.scrollIntoView({block: 'center'})); const at = await place(); await open(f, p, 'm15'); await back(f, p);
  ok(at > 50 && Math.abs(await place() - at) < 2 && await row(f, 'm15').evaluate(e => e === document.activeElement), `${tag}: Back returns to the same place in the list`, [at, await place()]);
  // One recipient: no Reply all. A mail that was made to fit offers its original in More, not above the message.
  l = await open(f, p, 'm27'); header(tag + ' wide mail', l, false);
  let items = await more(f, p); ok(items.join() === 'Forward,Mark unread,Reply in chat,Delete,Show original', `${tag}: Show original is in More, no Reply all to nobody`, items);
  await pick(f, 'Show original'); await p.waitForTimeout(400);
  ok(await f.evaluate(() => document.querySelector('.wm-framebox').classList.contains('wm-original')) && (await more(f, p)).includes('Fit to screen'), `${tag}: and back again`);
  await pick(f, 'Fit to screen'); await p.waitForTimeout(300);
  // The moved actions do what they did.
  await more(f, p); await pick(f, 'Mark unread'); await p.waitForTimeout(500);
  ok(last.at(-1).read === false && await row(f, 'm27').evaluate(e => e.classList.contains('unread')), `${tag}: Mark unread works from More`, last.at(-1));
  await open(f, p, 'm26'); await more(f, p); await pick(f, 'Delete'); await p.waitForTimeout(500);
  ok(last.at(-1).trashed === true && !await row(f, 'm26').count(), `${tag}: Delete works from More`, last.at(-1));
  await f.locator('.wm-undo').tap(); await p.waitForTimeout(500); ok(last.at(-1).trashed === false && await row(f, 'm26').count() === 1, `${tag}: with Undo`, last.at(-1));
  await open(f, p, 'm25'); await f.locator('.wm-bcell:visible', {hasText: 'Archive'}).tap(); await p.waitForTimeout(500); ok(last.at(-1).archived === true, `${tag}: Archive works`, last.at(-1));
  // Larger text, and the phone turned on its side.
  await open(f, p, 'm28'); await f.evaluate(() => { document.documentElement.style.fontSize = '150%'; }); await p.waitForTimeout(400); l = await f.evaluate(LOOK); await shot(p, name + '-large');
  ok(!l.cut && l.side <= 0 && l.cells.length === 3 && l.bar.right <= opt.w + 1 && l.time.right <= l.row.right + 1, `${tag}: larger text fits`, l);
  await f.evaluate(() => { document.documentElement.style.fontSize = ''; });
  for (const turned of [640, 852]) {
    await p.setViewportSize({width: turned, height: opt.w}); await p.waitForTimeout(700); l = await f.evaluate(LOOK); await shot(p, `${name}-turned-${turned}`);
    ok(turned < 720 ? l.row && l.cells.join() === 'Reply,Archive,More' && l.bar.bottom <= l.win + 1 : !l.row && l.buttons.includes('Reply all') && !l.bar, `${tag}: turned to ${turned} px`, l);
  }
  await p.setViewportSize({width: opt.w, height: 852}); await p.waitForTimeout(700); header(tag + ' turned back', await f.evaluate(LOOK), false);
  await back(f, p);
  // Reply in chat, last because it leaves Mail.
  await open(f, p, 'm20'); await more(f, p); await pick(f, 'Reply in chat'); await p.waitForTimeout(600);
  ok(/^Draft opened in Chats/.test(await f.locator('.wm-toast').textContent()), `${tag}: Reply in chat makes an unsent draft`, await f.locator('.wm-toast').textContent());
  ok(!errs.length, `${tag}: no page errors`, errs.slice(0, 3));
  await ctx.close();
}
// Mail on its own: the split view is pixel for pixel the same on and off; a narrow window gets the compact reader; folders.
async function desktop(browser) {
  const show = async (w, on) => {
    const ctx = await browser.newContext({viewport: {width: w, height: 800}, colorScheme: 'dark', hasTouch: true}), mail = stub(on);
    await ctx.route('https://x.test/**', route => { const rel = route.request().url().split('/wizard-mail/')[1]; return rel !== undefined ? mail(route, decodeURIComponent(rel)) : route.fulfill({status: 404, body: ''}); });
    const p = await ctx.newPage(); await p.goto('https://x.test/wizard-mail/'); await p.waitForSelector('.wm-item'); await p.waitForTimeout(500);
    return {ctx, p, mail};
  };
  for (const w of [1440, 900]) {
    const pics = [];
    for (const on of [false, true]) { const {ctx, p} = await show(w, on); for (const id of ['m29', 'm28']) { await open(p, p, id); await p.mouse.move(1, 1); pics.push(await p.locator('.wm-reader').screenshot()); } await shot(p, `desktop-${w}-${on ? 'on' : 'off'}`); await ctx.close(); }
    ok(pics[0].equals(pics[2]) && pics[1].equals(pics[3]), `desktop ${w}px: the open mail beside the list is the same picture on and off`);
  }
  for (const w of [650, 500]) { const {ctx, p} = await show(w, true); header(`narrow window ${w}px`, await open(p, p, 'm29'), true); await shot(p, `narrow-${w}`); await ctx.close(); }
  const {ctx, p, mail} = await show(412, true);
  const folder = async (label, cells, items) => {
    await p.locator('.wm-folders button', {hasText: label}).tap(); await p.waitForTimeout(500);
    const l = await open(p, p, 'm28'), got = await more(p, p);
    ok(l.cells.join() === cells && got.join() === items, `${label}: ${cells}; More: ${items}`, [l.cells, got]);
    await p.keyboard.press('Escape'); await p.waitForTimeout(200); await back(p, p);
  };
  await folder('Trash', 'Reply,To Inbox,More', 'Reply all,Forward,Mark unread');
  await folder('Sent', 'Reply,More', 'Reply all,Forward,Mark unread,Delete');
  await folder('Drafts', 'Edit and send,More', 'Delete');
  await folder('Archive', 'Reply,More', 'Reply all,Forward,Mark unread,Delete');
  // Switched off with a mail open (the Tracker's Try it): the reader goes back with no reload.
  await open(p, p, 'm29'); mail.state.on = false; await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(500);
  const l = await p.evaluate(LOOK); ok(!l.row && !l.pics && l.buttons.includes('Forward'), 'switched off with a mail open: back to how it was', l);
  await ctx.close();
}
(async () => {
  const browser = await chromium.launch();
  try {
    if (process.env.SWITCH === '0') await phone(browser, {w: 412, on: false});
    else {
      const all = [[320, 0], [320, 34], [393, 0], [393, 34], [412, 0], [412, 34], [393, 34, 'sepia']];
      for (const [w, safe, skin] of process.env.QUICK === '1' ? [[393, 34]] : all) await phone(browser, {w, safe, skin});
      await desktop(browser);
    }
  } catch (e) { fails.push('probe ran: ' + e.stack); }
  finally { await browser.close(); }
  for (const s of seen) console.log('ok  ', s);
  for (const f of fails) console.log('FAIL', f);
  process.exit(fails.length ? 1 : 0);
})();
