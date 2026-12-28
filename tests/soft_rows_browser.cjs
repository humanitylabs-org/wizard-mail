// wizard-mail issue 81 (switch soft-rows): unread rows with a whole-row fill, and muted colours behind a sender's
// initial when there is no picture. Runs the real Wizard phone shell (SHELL_DIR = a wizard-ux checkout) with Mail's web/
// over a stand-in API with made-up mail, inside Playwright (no ports): 320, 393 and 412 px in Nebula, Sepia (light) and
// Grove, then Mail on its own at desktop widths. SHOTS=<dir> saves pictures; SWITCH=0 runs only the off picture.
// Exit 0 holds, 1 broken, 77 cannot run (no Playwright or no wizard-ux checkout).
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

const PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const BROKEN = 'data:image/png;base64,AAAA';
// [name, address, unread, picture]; Maya writes twice, once with her address in capitals.
const MAIL = [['Maya Chen', 'MAYA@example.com', false], ['Cedar Workshop', 'post@cedar.example', false], ['Aperture Weekly', 'letters@aperture.example', true],
  ['Jamie Park', 'jamiemail@example.com', false], ['Field Notes', 'noteshello@field.example', true], ['River District', 'news@river.example', false, PIC],
  ['Studio Ledger', 'statementspost@ledger.example', true], ['Broken Photo', 'broken.photo@example.com', false, BROKEN], ['Maya Chen', 'maya@example.com', false], ['The Monday Brief', 'brief@themonday.example', true]];
function stub(on) {
  const flags = {}, state = {on};
  const rows = () => MAIL.map(([name, email, unread, avatar], i) => ({id: 'm' + i, account: 'a1', from: {name, email, ...(avatar ? {avatar} : {})}, to: [{name: 'Me', email: 'me@example.com'}],
    subject: `Made-up subject ${i}`, snippet: 'A made-up preview line.', date: new Date(Date.now() - (MAIL.length - i) * 47 * 60000).toISOString(), unread: flags['m' + i] ?? unread})).reverse();
  const handler = async (route, rel) => {
    const json = b => route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(b)});
    const q = new URL('https://x.test/' + rel).searchParams;
    if (rel === 'api/accounts') return json({sources: [{id: 'imap', name: 'Email', accounts: [{key: 'a1', label: 'Demo', email: 'demo@example.com', mail: true, status: 'active'}]}], needs_attention: []});
    if (rel.startsWith('api/switches')) return json({contract: 'wizard.app-switches/1', switches: [{id: 'soft-rows', on: state.on}]});
    if (rel.startsWith('api/messages')) return json({messages: q.get('folder') === 'sent' ? rows().slice(0, 4).map(m => ({...m, unread: false, from: m.to[0], to: [{name: m.from.name, email: m.from.email}]})) : rows()});
    if (rel.startsWith('api/message')) { const m = rows().find(x => x.id === q.get('id')); return json({message: {...m, from: {name: m.from.name, email: m.from.email}, cc: [], account_email: 'demo@example.com', body_text: 'Made-up text.'}}); }
    if (rel === 'api/update') { const b = JSON.parse(route.request().postData() || '{}'); if ('read' in b) flags[b.id] = !b.read; return json({ok: true}); }
    if (rel.startsWith('api/')) return json({items: [], messages: [], drafts: []});
    return serveFile(route, path.join(STATIC, rel || 'index.html'));
  };
  return Object.assign(handler, {state});
}
const ROWS = `(() => [...document.querySelectorAll('.wm-list .wm-item')].map(b => { const s = getComputedStyle(b), a = b.querySelector('.wm-avatar'), w = b.querySelector('.wm-when').getBoundingClientRect(), r = b.getBoundingClientRect();
  return {id: b.dataset.id, unread: b.classList.contains('unread'), bg: s.backgroundColor, wash: s.backgroundImage, h: r.height, right: w.right, dot: getComputedStyle(b.querySelector('.wm-udot')).backgroundColor,
    weight: getComputedStyle(b.querySelector('.wm-from')).fontWeight, tone: getComputedStyle(a).backgroundColor, img: !!a.querySelector('img'), letter: a.textContent}; }))()`;
// Real pixels: a colour is turned into sRGB numbers by the page's own canvas, over the skin's base.
const RGB = `(c => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--wz-base'); x.fillRect(0, 0, 1, 1); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); })`;
const lum = c => { const f = c.map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
const CLEAR = /^(rgba\(0, 0, 0, 0\)|transparent)$/;
const by = (rows, id) => rows.find(r => r.id === id);

async function check(tag, f, skin) {
  const rows = await f.evaluate(ROWS), unread = rows.filter(r => r.unread), read = rows.filter(r => !r.unread);
  ok(rows.length === MAIL.length && unread.length === 4, `${tag}: mixed rows show`, rows.length);
  ok(unread.every(r => !CLEAR.test(r.bg) && !CLEAR.test(r.dot) && +r.weight >= 700), `${tag}: unread rows have the fill, the dot and bold type`, unread[0]);
  ok(read.every(r => CLEAR.test(r.bg) && r.wash === 'none' && CLEAR.test(r.dot)), `${tag}: read rows keep the plain background and no dot`, read.filter(r => !CLEAR.test(r.bg) || r.wash !== 'none'));
  ok(new Set(rows.map(r => Math.round(r.h))).size === 1 && new Set(rows.map(r => Math.round(r.right))).size === 1, `${tag}: same row height and one line of times`, rows.map(r => [r.h, r.right]));
  const rgb = c => f.evaluate(`${RGB}(${JSON.stringify(c)})`), fill = await rgb(unread[0].bg), base = await rgb('transparent'), text = await rgb(await f.evaluate('getComputedStyle(document.querySelector(".wm-item")).color'));
  const second = await rgb(await f.evaluate('getComputedStyle(document.querySelector(".wm-item.unread .wm-subj")).color'));
  ok(ratio(fill, base) >= 1.12 && ratio(second, fill) >= 4.5 && ratio(text, fill) >= 7, `${tag}: the fill stands out and stays legible`, {fill, base, step: ratio(fill, base), text: ratio(text, fill)});
  if (skin === 'nebula') ok([0x23, 0x1a, 0x45].every((v, i) => Math.abs(v - fill[i]) <= 3), `${tag}: the Nebula fill is Chats' #231A45`, fill);
  const maya = [by(rows, 'm0'), by(rows, 'm8')];
  ok(maya[0].tone === maya[1].tone, `${tag}: one sender, one colour`, maya);
  const letters = rows.filter(r => !r.img), tones = [...new Set(letters.map(r => r.tone))];
  ok(tones.length >= 3, `${tag}: senders differ in colour`, tones);
  for (const t of tones) { const c = await rgb(t); ok(ratio(text, c) >= 4.5, `${tag}: the initial reads on ${t}`, ratio(text, c)); }
  ok(by(rows, 'm5').img && by(rows, 'm5').letter === '', `${tag}: a real picture stays`);
  ok(!by(rows, 'm7').img && by(rows, 'm7').letter === 'B' && !CLEAR.test(by(rows, 'm7').tone) && tones.includes(by(rows, 'm7').tone), `${tag}: a broken picture falls back to the coloured initial`, by(rows, 'm7'));
  return rows;
}
const readerTone = f => f.evaluate(() => { const t = document.querySelector('.wm-rfrom .wz-tile'); return t && getComputedStyle(t).backgroundColor; });
async function openAndBack(p, f, id, back, touch) {
  const row = f.locator(`.wm-item[data-id="${id}"]`);
  await (touch ? row.tap() : row.click()); await f.waitForSelector('.wm-rfrom'); await p.waitForTimeout(800);
  const tone = await readerTone(f);
  if (back) { const b = f.locator('.wm-back:visible, .wm-close:visible').first(); await (touch ? b.tap() : b.click()); await f.waitForSelector('.wm[data-view="list"]', {timeout: 5000}); await p.waitForTimeout(500); }
  return tone;
}
async function phone(browser, w, skin, on = true) {
  const tag = `${w}px ${skin}`;
  const ctx = await browser.newContext({viewport: {width: w, height: 852}, isMobile: true, hasTouch: true, deviceScaleFactor: process.env.SHOTS ? 2 : 1});
  await ctx.addInitScript(([app, skin]) => {
    if (window !== top) return;
    localStorage.setItem('wos.coached', 'true'); localStorage.setItem('wos.tour.done', '1'); localStorage.setItem('wux.apps.v1', JSON.stringify([app]));
    localStorage.setItem('wos.skin', skin);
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
  await p.goto('https://x.test/wizard-os-home/index.html?phone');
  await p.waitForFunction(() => !!window.__wos, null, {timeout: 30000}); await p.waitForTimeout(2500);
  await p.evaluate(() => { const a = window.WizCore?.apps?.('phone')?.APP?.['wizard-mail']; if (a) window.__wos.openApp(a); });
  let f = null;
  for (let i = 0; i < 40 && !f; i++) { await p.waitForTimeout(400); f = p.frames().find(x => x.url().includes('/wizard-mail/')); }
  if (!f) { ok(false, `${tag}: Mail opened`); await ctx.close(); return; }
  await f.waitForSelector('.wm-item'); await p.waitForTimeout(7000);  // the shell's coach tip lies over Back until then
  await shot(p, `phone-${w}-${skin}-${on ? 'on' : 'off'}`);
  if (!on) { console.log('off', JSON.stringify((await f.evaluate(ROWS)).slice(0, 3))); if (process.env.SWITCH === '0') { await openAndBack(p, f, 'm8', true, true); console.log('off, read row after Back', JSON.stringify(by(await f.evaluate(ROWS), 'm8'))); } await ctx.close(); return; }
  const before = await check(tag, f, skin);
  // A read row keeps nothing after a tap and Back; an unread one loses its fill and dot, and Mark unread brings both back.
  const tone = await openAndBack(p, f, 'm8', true, true);
  let r = by(await f.evaluate(ROWS), 'm8');
  ok(CLEAR.test(r.bg) && r.wash === 'none', `${tag}: no highlight left on a read row after Back`, r);
  ok(tone === r.tone, `${tag}: the reader shows the sender's colour`, [tone, r.tone]);
  await openAndBack(p, f, 'm9', true, true); r = by(await f.evaluate(ROWS), 'm9');
  ok(!r.unread && CLEAR.test(r.bg) && CLEAR.test(r.dot), `${tag}: opening an unread mail drops fill and dot`, r);
  await openAndBack(p, f, 'm9', false, true); await f.locator('.wz-chip', {hasText: 'Mark unread'}).tap(); await p.waitForTimeout(600);
  r = by(await f.evaluate(ROWS), 'm9');
  const was = by(before, 'm9');
  ok(r.unread && r.bg === was.bg && r.wash === 'none' && r.dot === was.dot && Math.abs(r.right - was.right) < .6 && r.h === was.h, `${tag}: Mark unread restores fill and dot, the time does not move`, {r, was});
  // A phone keeps :hover on the last tapped row; put it there and see that a read row stays plain.
  await f.locator('.wm-item[data-id="m8"]').hover(); r = by(await f.evaluate(ROWS), 'm8');
  ok(await f.evaluate(() => document.querySelector('.wm-item[data-id="m8"]').matches(':hover')) && CLEAR.test(r.bg) && r.wash === 'none', `${tag}: a hover left behind by a tap shows nothing`, r);
  const line = id => f.evaluate(id => getComputedStyle(document.querySelector(`.wm-item[data-id="${id}"]`), '::before').borderTopColor, id);
  ok(!CLEAR.test(await line('m8')) && CLEAR.test(await line('m9')), `${tag}: its hairline stays too, and a fill's edge has none`, [await line('m8'), await line('m9')]);
  // A row under the finger keeps its solid panel; an unread one keeps its fill as well.
  await p.mouse.move(1, 1);
  const swiped = await f.evaluate(() => ['m8', 'm9'].map(id => { const e = document.querySelector(`.wm-item[data-id="${id}"]`); e.classList.add('wm-swiping'); const s = getComputedStyle(e), v = [s.backgroundColor, s.backgroundImage]; e.classList.remove('wm-swiping'); return v; }));
  ok(swiped.every(v => !CLEAR.test(v[0])) && swiped[0][0] === swiped[1][0] && swiped[0][1] === 'none' && swiped[1][1] !== 'none', `${tag}: a swiped row keeps its solid panel`, swiped);
  ok(!errs.length, `${tag}: no page errors`, errs.slice(0, 3));
  await ctx.close();
}
async function desktop(browser, w, scheme) {
  const tag = `desktop ${w}px ${scheme}`;
  const ctx = await browser.newContext({viewport: {width: w, height: 800}, colorScheme: scheme});
  const mail = stub(true);
  await ctx.route('https://x.test/**', route => { const rel = route.request().url().split('/wizard-mail/')[1]; return rel !== undefined ? mail(route, decodeURIComponent(rel)) : route.fulfill({status: 404, body: ''}); });
  const p = await ctx.newPage(), errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto('https://x.test/wizard-mail/'); await p.waitForSelector('.wm-item'); await p.waitForTimeout(800);
  await shot(p, `desktop-${w}-${scheme}`);
  await check(tag, p, scheme === 'dark' ? 'nebula' : '');
  const at = async id => by(await p.evaluate(ROWS), id);
  const fill = (await at('m9')).bg;
  await p.locator('.wm-item[data-id="m8"]').hover(); ok((await at('m8')).wash !== 'none', `${tag}: a mouse still gets hover on a read row`);
  await p.locator('.wm-item[data-id="m9"]').hover(); let r = await at('m9'); ok(r.wash !== 'none' && r.bg === fill, `${tag}: hover keeps the unread fill under it`, r);
  await p.locator('.wm-item[data-id="m8"]').click(); await p.waitForSelector('.wm-rfrom'); await p.mouse.move(1, 1);
  r = await at('m8'); ok(r.wash !== 'none', `${tag}: the open mail shows as selected`, r);
  await shot(p, `desktop-${w}-${scheme}-open`);
  await check1(tag, p);
  await p.locator('.wm-close:visible').click(); await p.waitForTimeout(400);
  await p.keyboard.press('Shift+Tab'); await p.keyboard.press('Tab');
  const ring = await p.evaluate(() => { const a = document.activeElement; return a.classList.contains('wm-item') ? getComputedStyle(a).outlineStyle : 'not a row'; });
  ok(ring === 'solid', `${tag}: keyboard focus shows its ring on a row`, ring);
  // Off again (the Tracker's Try it): the page goes back to how it was, with no reload.
  mail.state.on = false; await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(500); await p.mouse.move(1, 1);
  const off = await p.evaluate(ROWS), plain = await p.evaluate(() => { const t = document.createElement('span'); t.className = 'wz-tile'; document.body.append(t); const c = getComputedStyle(t).backgroundColor; t.remove(); return c; });
  ok(off.every(x => CLEAR.test(x.bg) && x.tone === plain), `${tag}: switched off, no fill and no colours`, [plain, ...off.map(x => [x.id, x.bg, x.tone])]);
  ok(!errs.length, `${tag}: no page errors`, errs.slice(0, 3));
  await ctx.close();
}
// With a mail open beside it the list pane is narrow: the unread rows look the same there.
async function check1(tag, p) {
  const rows = await p.evaluate(ROWS), w = await p.evaluate(() => document.querySelector('.wm-list').clientWidth);
  ok(rows.filter(r => r.unread).every(r => !CLEAR.test(r.bg)) && new Set(rows.map(r => Math.round(r.right))).size === 1, `${tag}: same rows in the ${w} px pane beside an open mail`);
}
(async () => {
  const browser = await chromium.launch();
  try {
    if (process.env.SWITCH === '0') await phone(browser, 412, 'nebula', false);
    else {
      const quick = process.env.QUICK === '1';
      for (const w of quick ? [393] : [320, 393, 412]) await phone(browser, w, 'nebula');
      for (const skin of quick ? ['sepia'] : ['sepia', 'obsidian-light', 'grove', 'tide', 'ember', 'signal', 'obsidian']) await phone(browser, 393, skin);
      for (const w of quick ? [1440] : [1440, 900]) for (const s of ['dark', 'light']) await desktop(browser, w, s);
    }
  } catch (e) { fails.push('probe ran: ' + e.message); }
  finally { await browser.close(); }
  for (const s of seen) console.log('ok  ', s);
  for (const f of fails) console.log('FAIL', f);
  process.exit(fails.length ? 1 : 0);
})();
