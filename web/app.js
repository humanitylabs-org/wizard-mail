/* Wizard Mail: one inbox for the Google and Microsoft accounts on this Wizard.
 * Reads through this app's API (which asks the Google and Microsoft apps); connects new accounts with
 * WizardConnect (connect.js) without leaving the window. Mail is other people's text: it is shown, never run. */
(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const root = $('.wm');
  const listEl = $('.wm-list'), reader = $('.wm-reader'), toast = $('.wm-toast');
  const MARKABLE = new Set(['inbox', 'archive']);
  const UNREADABLE = new Set(['inbox']);
  const FOLDERS = [['inbox', 'Inbox'], ['sent', 'Sent'], ['drafts', 'Drafts'], ['archive', 'Archive'], ['trash', 'Trash']];
  const state = { accounts: null, scope: 'all', folder: 'inbox', q: '', unread: false, messages: [], cursor: null, open: null, view: 'list', loading: 0, older: 'idle', olderError: '', lastLoad: 0, compose: null, shown: '', finding: false };
  // Fixed icons (constant markup, never mail text).
  const ICON = {
    reply: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 8L4 13l6 5M4 13h10a6 6 0 0 1 6 6"/></svg>',
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4"/></svg>',
    archive: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v4H4zM5.5 9v10h13V9M10 13h4"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4.5h4V7M6.5 7l1 13h9l1-13"/></svg>',
    inbox: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13l2.5-8h11L20 13v6H4zM4 13h5l1 2h4l1-2h5"/></svg>',
    more: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01"/></svg>',
    chevron: '<svg class="wm-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    nopics: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M3 3l18 18"/></svg>',
  };

  // ---------- small helpers ----------
  function el(tag, text, cls, attrs) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) n.setAttribute(k, v);
    return n;
  }
  function button(text, fn, cls = 'wz-button', attrs) { const b = el('button', text, cls, { type: 'button', ...attrs }); b.onclick = fn; return b; }
  let toastTimer = null;
  function say(text, undo) {
    toast.replaceChildren(el('span', text));
    if (undo) toast.append(button('Undo', () => { toast.textContent = ''; undo(); }, 'wm-undo'));
    toast.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.classList.remove('on'); toast.textContent = ''; }, undo ? 6000 : 3500);
  }
  async function api(path, body) {
    const init = body === undefined ? { headers: { 'X-Wizard-Request': 'mail' } }
      : { method: 'POST', headers: { 'X-Wizard-Request': 'mail', 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const r = await fetch(path, { credentials: 'same-origin', ...init });
    const v = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error((v.error && v.error.message) || 'Mail could not do that.'); e.code = v.error && v.error.code; throw e; }
    return v;
  }
  function who(p) { return p ? (p.name || p.email || '') : ''; }
  function initial(text) { return (String(text || '?').trim()[0] || '?').toUpperCase(); }
  function when(iso, long) {
    const d = new Date(iso || '');
    if (isNaN(d)) return '';
    const now = new Date();
    if (long) return d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  }
  function mailAccounts() { return state.accounts ? state.accounts.sources.flatMap(s => s.accounts).filter(a => a.mail && a.status === 'active') : []; }
  function accountName(key) { const a = mailAccounts().find(x => x.key === key); return a ? (a.label || a.email) : 'All inboxes'; }
  function narrow() { return root.clientWidth < 720; }
  // Phone-sized window: thumb bars at the bottom and the newest mail at the bottom of the list.
  function phoneSize() { return root.clientWidth < 600; }
  function setView(v) { state.view = v; root.dataset.view = v; syncTabs(); }
  // Compact list (Miguel's default): sender, subject, time and the unread dot; Settings brings previews back.
  // Kept on this device only.
  const PREVIEWS = 'wizard-mail.previews';
  const FOLD = 'wizard-mail.accounts-folded';
  function accountsFolded() { try { return localStorage.getItem(FOLD) === '1'; } catch (_) { return false; } }
  function setAccountsFolded(on) { try { if (on) localStorage.setItem(FOLD, '1'); else localStorage.removeItem(FOLD); } catch (_) {} }
  function previewsOn() { try { return localStorage.getItem(PREVIEWS) === '1'; } catch (_) { return false; } }
  function setPreviews(on) {
    try { if (on) localStorage.setItem(PREVIEWS, '1'); else localStorage.removeItem(PREVIEWS); } catch (_) {}
    root.classList.toggle('wm-compact', !on);
    renderList();
  }
  root.classList.toggle('wm-compact', !previewsOn());

  // ---------- Back: reader -> list (phone); sheets and layers register their own ----------
  if (window.WizardApp && window.WizardApp.version === 1) {
    window.WizardApp.ready({ name: 'wizard-mail', version: '0.24.0' });
    window.WizardApp.back.register({
      // The reader opens beside the list (or over it on a phone); Back, Escape and ✕ close it and leave the list as it was.
      canGoBack: () => state.view === 'reader' || state.finding,
      back: () => {
        if (state.view === 'reader') { closeReader(); return true; }
        if (state.finding) { unfind(); return true; }
        return false;
      },
    });
  }

  // ---------- accounts and connect ----------
  async function loadAccounts() {
    state.accounts = await api('api/accounts');
    renderSide();
    const connected = mailAccounts().length > 0;
    $('.wm-connect').hidden = connected;
    root.classList.toggle('wm-empty-box', !connected);
    if (!connected) renderConnect();
    const attention = state.accounts.needs_attention || [];
    const banner = $('.wm-banner');
    banner.hidden = !attention.length;
    banner.replaceChildren();
    if (attention.length) {
      banner.append(el('span', `${attention.map(a => a.email).join(', ')} needs a new sign-in.`), button('Fix', () => connect(attention[0].source), 'wz-button secondary small'));
    }
    if (state.scope !== 'all' && !mailAccounts().some(a => a.key === state.scope)) state.scope = 'all';
    return connected;
  }
  function available() {
    const out = {};
    for (const s of (state.accounts ? state.accounts.sources : [])) out[s.id] = s.available;
    return out;
  }
  // Google through Connected accounts (wizard-connectors#15, on for everyone since wizard-mail#29): Mail lists the
  // `connected` source. Then Google means the Google app in Connected accounts: no Quick
  // connect (Composio), no second Google app.
  function connectedOn() { return !!(state.accounts && state.accounts.sources.some(s => s.id === 'connected')); }
  function srcName(id) { return id === 'microsoft' ? 'Microsoft' : id === 'imap' ? 'IMAP' : 'Google'; }
  function connectedSheet() {
    const src = state.accounts.sources.find(s => s.id === 'connected') || {};
    const waiting = (src.accounts || []).filter(a => !a.mail);
    const steps = el('ol', null, 'wm-steps');
    for (const t of ['Open Connected accounts. Your Google app lives there (set it up once if you have not).',
      'On each Google account, tap Allow next to Mail and finish on Google’s screen.',
      'Come back here: your Gmail shows up by itself.']) steps.append(el('li', t));
    const open = el('a', 'Open Connected accounts', 'wz-button', { href: '/connected-accounts/', target: '_top' });
    const again = button('Check again', async () => { closeSheet(); if (await loadAccounts().catch(() => false)) load(true); }, 'wz-button secondary');
    const acts = el('div', null, 'wz-actions'); acts.append(open, again);
    const note = !src.available ? el('p', (src.error && src.error.message) || 'Connected accounts is not reachable. Is it installed?', 'wc-bad')
      : waiting.length ? el('p', `${waiting.map(a => a.email).join(', ')}: tap Allow next to Mail in Connected accounts.`, 'muted') : null;
    openSheet('Connect Google', el('p', 'Mail uses the Google accounts in Connected accounts: one Google app and one sign-in for Mail and Calendar. Nobody else is involved.', 'muted'),
      steps, ...(note ? [note] : []), acts);
  }
  // Connect Gmail from inside Mail (wizard-connectors#21, on for everyone since wizard-mail#29): one sheet, Continue to Google,
  // and Google's Allow is the owner's only step. Connected accounts starts the sign-in on the owner's Google app and turns
  // its Gmail for Mail on by itself. Quick connect and your own Google app stay next to it.
  function connectHere() { return !!(state.accounts && state.accounts.connect_here); }
  let herePoll = null;
  function hereSheet(backToSettings) {
    const status = el('p', 'Your Google app in Connected accounts does the sign-in. Tap Continue, then Allow on Google’s screen. Nobody else is involved.', 'muted');
    const go = button('Continue to Google', () => hereGo(go, status, backToSettings));
    const others = el('div', null, 'wz-list');
    const other = el('button', null, 'wz-row', { type: 'button' });
    other.onclick = () => { stopHere(); closeSheet(); window.WizardConnect.open({ purpose: 'mail', source: 'google', available: available(), onDone: connectDone(backToSettings) }); };
    const main = el('span', null, 'wz-main');
    main.append(el('b', 'Other ways'), el('small', 'Quick connect or your own Google app'));
    other.append(el('span', '⚙', 'wz-tile', { 'aria-hidden': 'true' }), main, el('span', '›', 'chev', { 'aria-hidden': 'true' }));
    others.append(other);
    const acts = el('div', null, 'wz-actions'); acts.append(go);
    openSheet('Connect Gmail', status, acts, others);
  }
  async function hereGo(go, status, backToSettings) {
    // Browsers only allow a window opened inside the tap: open it now, point it at Google once the URL is back.
    let win = null;
    try { win = window.open('', '_blank'); } catch (_) { win = null; }
    go.disabled = true;
    let out;
    try { out = await api('api/connected-connect', {}); } catch (e) {
      if (win) win.close();
      go.disabled = false;
      const msg = e.code === 'google_configuration_required' ? 'Your Google app is not set up yet. Ask your agent: “set up my Google app in Connected accounts”, then come back.'
        : (e.code === 'service_off' || e.code === 'not_found') ? 'Update Connected accounts, then try again.' : e.message;
      status.className = 'wc-bad'; status.textContent = msg;
      return;
    }
    if (win) { try { win.opener = null; win.location.href = out.authorization_url; } catch (_) { win = null; } }
    status.className = 'muted';
    status.textContent = 'Tap Allow on Google’s screen. Your Gmail shows up here by itself.';
    if (!win) {
      const link = el('a', 'Open Google’s screen', 'wz-button', { href: out.authorization_url, target: '_blank', rel: 'noopener' });
      go.replaceWith(link);
    } else { go.disabled = false; go.className = 'wz-button secondary'; go.textContent = 'Open Google again'; }
    waitHere(backToSettings);
  }
  function stopHere() { if (herePoll) { clearInterval(herePoll); herePoll = null; } }
  function waitHere(backToSettings) {
    stopHere();
    const before = new Set(mailAccounts().map(a => a.key));
    const until = Date.now() + 10 * 60 * 1000;
    herePoll = setInterval(async () => {
      if (Date.now() > until || !(sheet && sheet.open)) return stopHere();
      let acc;
      try { acc = await api('api/accounts'); } catch (_) { return; }
      const added = (acc.sources || []).flatMap(s => s.accounts).find(a => a.source === 'connected' && a.mail && a.status === 'active' && !before.has(a.key));
      if (!added) return;
      stopHere(); closeSheet();
      connectDone(backToSettings)({ email: added.email });
    }, 3000);
  }
  function connectDone(backToSettings) {
    return async result => {
      if (result && result.email) say(`Connected ${result.email}.`);
      if (await loadAccounts().catch(() => false)) load(true);
      if (backToSettings) openSettings();
    };
  }
  // ---------- IMAP accounts (wizard-mail#75; on for everyone since 0.21.0): any mailbox with a server name and password ----------
  function imapSheet(backToSettings) {
    const form = el('form', null, 'wm-compose wm-imapform', { autocomplete: 'off' });
    const field = (label, input) => { const w = el('label', null, 'wm-cfield'); w.append(el('span', label), input); return w; };
    const input = (name, type, attrs) => el('input', null, 'wz-field', { name, type, autocapitalize: 'off', spellcheck: 'false', ...attrs });
    const mail = input('email', 'email', { inputmode: 'email', required: '', 'aria-label': 'Email address', placeholder: 'you@example.com' });
    const pass = input('password', 'password', { required: '', 'aria-label': 'Password', autocomplete: 'new-password' });
    const host = input('host', 'text', { required: '', 'aria-label': 'IMAP server', placeholder: 'imap.example.com' });
    const port = input('port', 'number', { 'aria-label': 'Port', min: '1', max: '65535', value: '993' });
    const sec = el('select', null, 'wz-field', { name: 'security', 'aria-label': 'Security' });
    for (const [v, t] of [['ssl', 'SSL/TLS (port 993)'], ['starttls', 'STARTTLS (port 143)']]) sec.append(el('option', t, null, { value: v }));
    const user = input('username', 'text', { 'aria-label': 'User name', placeholder: 'Same as the email address' });
    const label = input('label', 'text', { 'aria-label': 'Your name', maxlength: '40', placeholder: 'Optional' });
    let hostTouched = false;
    host.addEventListener('input', () => { hostTouched = true; });
    mail.addEventListener('input', () => { const d = mail.value.split('@')[1]; if (!hostTouched && d) host.value = `imap.${d.trim().toLowerCase()}`; });
    sec.addEventListener('change', () => { if (port.value === '993' || port.value === '143' || !port.value) port.value = sec.value === 'ssl' ? '993' : '143'; });
    const line = el('p', '', 'wm-cmsg', { role: 'alert' });
    const go = el('button', 'Connect', 'wz-button', { type: 'submit' });
    const acts = el('div', null, 'wz-actions'); acts.append(go);
    form.append(el('p', 'Inbox, search and drafts from any mailbox that speaks IMAP. The password stays on your Wizard; agents can search and write drafts, never send. Some providers want an app password for IMAP.', 'muted'),
      field('Email', mail), field('Password', pass), field('IMAP server', host), field('Security', sec), field('Port', port),
      field('User name', user), field('Your name', label), line, acts);
    form.onsubmit = async e => {
      e.preventDefault();
      go.disabled = true; line.textContent = 'Checking the mailbox…';
      try {
        const out = await api('api/imap/add', { email: mail.value.trim(), password: pass.value, host: host.value.trim(), port: Number(port.value) || undefined,
          security: sec.value, username: user.value.trim() || undefined, label: label.value.trim() || undefined });
        pass.value = '';
        closeSheet();
        connectDone(backToSettings)({ email: out.account.email });
      } catch (err) { line.textContent = err.message; go.disabled = false; }
    };
    openSheet('Connect an IMAP mailbox', form);
    mail.focus();
  }
  function imapRow(backToSettings) {
    return { id: 'imap', name: 'Other email (IMAP)', sub: 'Any mailbox with a server name and password', tile: '@', go: () => imapSheet(backToSettings) };
  }
  function connect(source, backToSettings) {
    if (source === 'imap') return imapSheet(backToSettings);
    if (connectHere() && (source === 'google' || source === 'connected')) return hereSheet(backToSettings);
    if (connectedOn() && (source === 'google' || source === 'connected')) return connectedSheet();
    window.WizardConnect.open({ purpose: 'mail', source, available: available(), more: [imapRow(backToSettings)], instead: connectHere() ? { google: () => hereSheet(backToSettings) } : connectedOn() ? { google: connectedSheet } : undefined, onDone: async result => {
      if (result && result.email) say(`Connected ${result.email}.`);
      if (await loadAccounts().catch(() => false)) load(true);
      if (backToSettings) openSettings();
    } });
  }
  // Settings (settings.js): connected accounts and what agents may do with mail, modelled on Messenger's.
  function openSettings() {
    window.WizardMailSettings.open({
      accounts: () => state.accounts, say, previews: previewsOn, setPreviews, api,
      connect: source => connect(source, true),
      changed: async () => { if (await loadAccounts().catch(() => false)) load(true); else { state.messages = []; renderList(); } },
    });
  }
  function renderConnect() {
    const box = $('.wm-connect');
    const card = el('div', null, 'wm-hello');
    card.append(el('span', '✉', 'wz-tile wm-hello-tile', { 'aria-hidden': 'true' }), el('h2', 'Connect your email'),
      el('p', 'Choose where your mail lives. You sign in once in a small window; Mail does the rest.', 'muted'));
    const list = el('div', null, 'wz-list wm-hello-list');
    for (const s of (state.accounts ? state.accounts.sources : [])) {
      if (s.id === 'google' && connectedOn()) continue;  // Google is Connected accounts' row
      if (s.id === 'imap') {
        if (!s.available) continue;
        const m = imapRow(false);
        const r = el('button', null, 'wz-row', { type: 'button' });
        r.onclick = m.go;
        const main = el('span', null, 'wz-main');
        main.append(el('b', m.name), el('small', m.sub));
        r.append(el('span', m.tile, 'wz-tile', { 'aria-hidden': 'true' }), main, el('span', '›', 'chev', { 'aria-hidden': 'true' }));
        list.append(r);
        continue;
      }
      const src = s.id === 'connected' ? { mail: 'Gmail, through Connected accounts' } : window.WizardConnect.sources[s.id];
      if (!src) continue;
      if (s.id === 'connected') {
        const r = el('button', null, 'wz-row', { type: 'button' });
        r.onclick = () => connect('connected');
        const main = el('span', null, 'wz-main');
        main.append(el('b', 'Google'), el('small', src.mail));
        r.append(el('span', 'G', 'wz-tile', { 'aria-hidden': 'true' }), main, el('span', '›', 'chev', { 'aria-hidden': 'true' }));
        list.append(r);
        continue;
      }
      const r = el('button', null, 'wz-row', { type: 'button' });
      r.disabled = !s.available;
      r.onclick = () => connect(s.id);
      const main = el('span', null, 'wz-main');
      main.append(el('b', s.name), el('small', s.available ? src.mail : `Get the ${s.name} app first`));
      r.append(el('span', s.name[0], 'wz-tile', { 'aria-hidden': 'true' }), main, el('span', '›', 'chev', { 'aria-hidden': 'true' }));
      list.append(r);
    }
    card.append(list);
    box.replaceChildren(card);
  }

  // ---------- side and folder chips ----------
  function renderSide() {
    const nav = $('.wm-nav-accounts');
    nav.replaceChildren();
    const accounts = mailAccounts();
    const all = button('All inboxes', () => pickScope('all'), 'wm-navitem wm-navall' + (state.scope === 'all' ? ' on' : ''));
    // The account inboxes fold away under All inboxes (issue 64); folding changes only the side list, never what the
    // list shows, and is remembered on this device. All inboxes always stays.
    const folded = accountsFolded();
    const head = el('div', null, 'wm-allrow');
    head.append(all);
    if (accounts.length) {
      const fold = button('', () => { setAccountsFolded(!accountsFolded()); renderSide(); $('.wm-acctfold')?.focus(); }, 'wm-icon wm-acctfold',
        { 'aria-expanded': String(!folded), 'aria-controls': 'wm-accts', 'aria-label': folded ? 'Show accounts' : 'Hide accounts', title: folded ? 'Show accounts' : 'Hide accounts' });
      fold.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
      head.append(fold);
    }
    nav.append(head);
    const list = el('div', null, 'wm-accts', { id: 'wm-accts' });
    list.hidden = folded;
    nav.append(list);
    for (const a of accounts) {
      const b = button('', () => pickScope(a.key), 'wm-navitem' + (state.scope === a.key ? ' on' : ''));
      const text = el('span', null, 'wm-navtext');
      text.append(el('b', a.label || srcName(a.source)), el('small', a.email));
      b.append(el('span', initial(a.label || srcName(a.source)[0]), 'wm-dot', { 'aria-hidden': 'true' }), text);
      list.append(b);
    }
    const folders = $('.wm-nav-folders');
    // Unread sits under Inbox: in the side list as Inbox's own sub-item, in the chip layout as a chip under the Inbox chip.
    folders.replaceChildren(...FOLDERS.flatMap(([id, label]) => {
      const on = state.folder === id && !(id === 'inbox' && state.unread);
      const b = button('', () => pickFolder(id, false), 'wm-navitem' + (on ? ' on' : ''), { 'data-folder': id });
      b.append(el('span', label, 'wm-grow'));
      if (id === 'drafts') b.append(el('span', '', 'wm-dcount'));
      if (id !== 'inbox') return [b];
      b.append(el('span', '', 'wm-count'));
      const sub = button('', () => pickFolder('inbox', true), 'wm-navitem wm-navsub' + (state.folder === 'inbox' && state.unread ? ' on' : ''));
      sub.append(el('span', 'Unread', 'wm-grow'), el('span', '', 'wm-count'));
      return [b, sub];
    }));
    $('.wm-folders').replaceChildren(...FOLDERS.map(([id, label]) => {
      const c = button(label, () => pickFolder(id), 'wz-chip wm-fchip', { role: 'tab', 'aria-selected': String(state.folder === id), 'data-folder': id });
      if (id === 'inbox') c.append(el('span', '', 'wm-count'));
      if (id === 'drafts') c.append(el('span', '', 'wm-dcount'));
      return c;
    }));
    if (!$('.wm-unreadf .wm-count')) $('.wm-unreadf').append(el('span', '', 'wm-count'));
    showCounts();
    $('.wm-scope').textContent = accountName(state.scope) + (accounts.length > 1 ? ' ▾' : '');
    // Mark all as read: for mail that arrives (Inbox, Archive); Sent, Drafts and Trash have nothing to review.
    $('.wm-markall').hidden = !accounts.length || !MARKABLE.has(state.folder);
    // Unread filter (Inbox only): stays on across accounts; leaving the Inbox turns it off.
    const uf = $('.wm-unreadf');
    $('.wm-filter').hidden = !UNREADABLE.has(state.folder);
    uf.setAttribute('aria-pressed', String(state.unread));
    syncTabs();
  }
  // Unread count on Inbox (chip and side item) and the Unread chip, from the same list the app badge counts
  // (newest 50 unread inbox mail; '50+' when there is more). Follows the account picked at the top.
  function unreadCount() {
    let n = 0;
    if (state.scope === 'all') n = unreadKeys.size;
    else { const pre = `msg:${state.scope}:`; for (const k of unreadKeys) if (k.startsWith(pre)) n++; }
    if (!n) return '';
    return unreadMore ? `${n}+` : String(n);
  }
  function showCounts() {
    const text = unreadCount();
    for (const c of document.querySelectorAll('.wm-count')) { c.textContent = text; c.hidden = !text; }
    const label = text ? `, ${text} unread` : '';
    for (const b of document.querySelectorAll('[data-folder="inbox"]')) b.setAttribute('aria-label', 'Inbox' + label);
    $('.wm-unreadf').setAttribute('aria-label', 'Unread' + (text ? `, ${text}` : ''));
    const d = draftCount();
    for (const c of document.querySelectorAll('.wm-dcount')) { c.textContent = d; c.hidden = !d; }
    for (const b of document.querySelectorAll('[data-folder="drafts"]')) b.setAttribute('aria-label', 'Drafts' + (d ? `, ${d} waiting` : ''));
    renderDrafts();
  }
  // ---------- drafts waiting (issue 11) ----------
  // Drafts the agent (or he) saved are waiting to be sent: a count on Drafts, like every mail app, and on top of the
  // Inbox a small "Drafts waiting for you" strip with who each goes to, its subject and account. One tap opens it.
  // Behind the owner switch drafts-waiting (GET/POST api/switches, wizard.app-switches/1), off by default; the
  // Tracker's Try it may flip it, so it is read again whenever Mail becomes visible.
  let switches = [];
  const switchOn = (id) => !!switches.find(x => x.id === id)?.on;
  async function loadSwitches() {
    const was = switchOn('drafts-waiting');
    try {
      const r = await fetch('api/switches', { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Wizard-Switch': '1' } });
      if (r.ok) switches = (await r.json()).switches || [];
    } catch (_) { /* keep the last known switches (off by default) */ }
    const now = switchOn('drafts-waiting');
    if (now && !was) loadDrafts();
    else if (!now && was) showCounts();
  }
  let drafts = { drafts: [], count: 0, more: false }, draftsFor = '';
  function draftCount() { return switchOn('drafts-waiting') && drafts.count ? (drafts.more ? `${drafts.count}+` : String(drafts.count)) : ''; }
  async function loadDrafts() {
    if (!switchOn('drafts-waiting') || !mailAccounts().length) return;
    const scope = state.scope;
    try {
      const v = await api('api/drafts?' + new URLSearchParams({ account: scope }));
      if (scope !== state.scope) return;
      drafts = v; draftsFor = scope;
      showCounts();
    } catch (_) {}
  }
  function openDraft(d) {
    pickFolder('drafts');
    openMessage({ id: d.id, account: d.account, account_email: d.account_email, to: d.to, subject: d.subject, date: d.date });
  }
  function renderDrafts() {
    const strip = $('.wm-drafts');
    if (!strip) return;
    const list = draftsFor === state.scope ? drafts.drafts || [] : [];
    const show = switchOn('drafts-waiting') && state.folder === 'inbox' && !state.q && list.length > 0 && mailAccounts().length > 0;
    strip.hidden = !show;
    if (!show) { strip.replaceChildren(); return; }
    const n = draftCount();
    const byAgent = list.filter(d => d.agent).length;
    const head = button('', () => pickFolder('drafts'), 'wm-dhead');
    head.append(el('span', '✎', 'wm-dicon', { 'aria-hidden': 'true' }),
      el('b', `${n} ${list.length === 1 && !drafts.more ? 'draft' : 'drafts'} waiting for you`, 'wm-grow'),
      el('span', byAgent ? (byAgent === list.length ? 'from your agent' : `${byAgent} from your agent`) : '', 'wm-dby'),
      el('span', 'Drafts ›', 'wm-dgo'));
    const rows = el('div', null, 'wm-drows');
    const many = mailAccounts().length > 1;
    for (const d of list.slice(0, 3)) {
      const r = button('', () => openDraft(d), 'wm-drow');
      const to = (d.to || []).map(who).filter(Boolean);
      const line = el('span', null, 'wm-dline');
      line.append(el('b', to.length ? 'To ' + to.join(', ') : '(no recipient)', 'wm-dto'), el('time', when(d.date), 'wm-when', { datetime: d.date || '' }));
      const sub = el('span', null, 'wm-dsub');
      sub.append(el('span', d.subject || '(no subject)', 'wm-dsubj'));
      if (many || state.scope === 'all') sub.append(el('small', d.account_email || '', 'wm-dacct'));
      if (d.agent) sub.append(el('small', d.agent === 'main' ? 'by your agent' : `by ${d.agent}`, 'wz-chip wm-dtag'));
      const main = el('span', null, 'wm-dmain');
      main.append(line, sub);
      r.append(main);
      rows.append(r);
    }
    if (list.length > 3) rows.append(button(`See all ${n}`, () => pickFolder('drafts'), 'wm-dmore'));
    strip.replaceChildren(head, rows);
  }
  function unreadOnly() { return state.unread && UNREADABLE.has(state.folder); }
  function toggleUnread() { state.unread = !state.unread; renderSide(); load(true); }
  function pickScope(key) { state.scope = key; closeSheet(); renderSide(); load(true); }
  function pickFolder(id, unread) { state.folder = id; if (unread !== undefined) state.unread = unread; else if (id !== 'inbox') state.unread = false; renderSide(); load(true); }
  let sheet = null;
  function openSheet(title, ...children) {
    // A closed sheet is never opened again: its close event may still be on its way, and would end the new one's work.
    if (!sheet || !sheet.open) { if (sheet) sheet.remove(); sheet = el('dialog', null, 'wz-sheet wm-sheet'); document.body.append(sheet); }
    sheet.setAttribute('aria-label', title);
    sheet.replaceChildren(...sheet.querySelectorAll(':scope > .wz-sheet-grip, :scope > .wz-sheet-x'), el('h2', title), ...children);
    window.WzSheet.open(sheet);
  }
  function closeSheet() { if (sheet && sheet.open) window.WzSheet.close(sheet); }
  function scopeSheet() {
    const list = el('div', null, 'wz-list');
    const add = (key, title, sub) => {
      const r = button('', () => pickScope(key), 'wz-row');
      const main = el('span', null, 'wz-main'); main.append(el('b', title)); if (sub) main.append(el('small', sub));
      r.append(el('span', key === 'all' ? '✉' : initial(title), 'wz-tile', { 'aria-hidden': 'true' }), main, el('span', state.scope === key ? '✓' : '', 'chev'));
      list.append(r);
    };
    add('all', 'All inboxes', `${mailAccounts().length} accounts`);
    for (const a of mailAccounts()) add(a.key, a.label || a.email, `${srcName(a.source)}${a.label ? ' · ' + a.email : ''}`);
    openSheet('Show mail from', list, button('+ Add account', () => { closeSheet(); connect(); }, 'wz-button secondary'));
  }

  // ---------- list ----------
  function listKey() { return [state.scope, state.folder, state.q, unreadOnly() ? 'u' : ''].join('|'); }
  // load(true): first page. A refresh of the same list keeps the rows on screen (and, on a phone, the place he is
  // reading) until the new page arrives; a new folder/account/search starts at the newest mail.
  async function load(fresh, opts = {}) {
    if (!mailAccounts().length) return;
    if (!fresh) return loadOlder();
    const mine = ++state.loading;
    state.older = 'idle';
    const same = fresh && state.shown === listKey() && state.messages.length && listEl.querySelector('.wm-item');
    let place = 'keep';
    state.cursor = null;
    if (!same) { place = 'newest'; listEl.replaceChildren(el('div', 'Loading…', 'wm-loading')); }
    else if (opts.toNewest) place = 'newest';
    loadDrafts();
    try {
      const v = await api('api/messages?' + listQuery());
      if (mine !== state.loading) return;
      state.messages = v.messages;
      state.cursor = v.cursor;
      state.lastLoad = Date.now();
      state.shown = listKey();
      renderList(place);
      if (v.errors && v.errors.length) say(`${v.errors[0].email}: ${v.errors[0].message}`);
    } catch (e) {
      if (mine !== state.loading) return;
      listEl.replaceChildren(el('div', null, 'wz-empty'));
      listEl.firstChild.append(el('strong', 'Mail did not load'), el('p', e.message), button('Try again', () => load(true), 'wz-button secondary'));
    }
  }
  function listQuery(cursor) {
    const qs = new URLSearchParams({ account: state.scope, folder: state.folder });
    if (state.q) qs.set('q', state.q);
    if (unreadOnly()) qs.set('unread', '1');
    if (cursor) qs.set('cursor', cursor);
    return qs;
  }
  // Older mail loads by itself as he scrolls toward it (issue 64; no Load more button): a marker row at the end of
  // the list (the top on a phone, where the newest mail is at the bottom) asks for the next page as it comes near.
  // New rows are added to the same list without duplicates; the place he reads and the open message stay. A page
  // that fails leaves every loaded row and turns the marker into "Older mail did not load · Try again".
  const messageKey = m => `${m.account}|${m.id}`;
  async function loadOlder() {
    if (!state.cursor || state.older === 'loading') return;
    const gen = state.loading, cursor = state.cursor;
    state.older = 'loading';
    drawOlder();
    try {
      const v = await api('api/messages?' + listQuery(cursor));
      if (gen !== state.loading || cursor !== state.cursor) return;
      const seen = new Set(state.messages.map(messageKey));
      const fresh = (v.messages || []).filter(m => { const k = messageKey(m); if (seen.has(k)) return false; seen.add(k); return true; });
      state.messages = state.messages.concat(fresh);
      state.cursor = v.cursor;
      state.older = 'idle';
      renderList('older', fresh);
      if (v.errors && v.errors.length) say(`${v.errors[0].email}: ${v.errors[0].message}`);
    } catch (e) {
      if (gen !== state.loading || cursor !== state.cursor) return;
      state.older = 'failed';
      state.olderError = e.message;
      drawOlder();
    }
  }
  const olderWatch = new IntersectionObserver(seen => {
    if (seen.some(x => x.isIntersecting) && state.older === 'idle') loadOlder();
  }, { root: listEl, rootMargin: '600px 0px' });
  function olderRow() {
    olderWatch.disconnect();
    if (!state.cursor) return null;
    const row = el('div', null, 'wm-older', { 'aria-live': 'polite' });
    olderWatch.observe(row);
    return row;
  }
  function drawOlder() {
    const row = listEl.querySelector('.wm-older');
    if (!row) return;
    if (state.older === 'failed') {
      row.replaceChildren(el('span', 'Older mail did not load', 'wm-olderfail'), button('Try again', () => { state.older = 'idle'; loadOlder(); }, 'wz-button secondary small'));
      row.title = state.olderError || '';
    } else row.replaceChildren(el('span', state.older === 'loading' ? 'Loading older mail…' : '', 'wm-olderwait'));
  }
  // Phone (narrow window): newest at the bottom, like a chat; opens at the newest, older mail loads at the top, and new
  // mail never moves what he is reading while scrolled up. Wide windows stay newest-first from the top.
  let stick = true, phoneOrder = null;
  function nearEnd() { return listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 8; }
  listEl.addEventListener('scroll', () => { if (phoneOrder) stick = nearEnd(); }, { passive: true });
  function toNewest() { if (phoneOrder) { listEl.scrollTop = listEl.scrollHeight; stick = true; } else listEl.scrollTop = 0; }
  function anchorRow() {
    // the lowest row he can see, and where it sits, so a re-render can put it back
    const box = listEl.getBoundingClientRect();
    let best = null;
    for (const n of listEl.querySelectorAll('.wm-item')) {
      const r = n.getBoundingClientRect();
      if (r.top < box.bottom && r.bottom > box.top) best = { id: n.dataset.id, off: r.top - box.top };
    }
    return best;
  }
  function renderList(place = 'keep', added) {
    const phone = phoneSize();
    const flipped = phoneOrder !== null && phoneOrder !== phone;
    const anchor = phone && phoneOrder && ((!stick && place === 'keep') || place === 'older') ? anchorRow() : null;
    phoneOrder = phone;
    if (!state.messages.length) {
      const empty = el('div', null, 'wz-empty');
      if (unreadOnly() && !state.q) empty.append(el('strong', 'No unread mail'), el('p', 'You have read everything here.'));
      else empty.append(el('strong', state.q ? 'Nothing matches' : 'Nothing here'), el('p', state.q ? 'Try other words.' : 'New mail shows up here.'));
      listEl.replaceChildren(empty);
      return;
    }
    const many = mailAccounts().length > 1 && state.scope === 'all';
    if (!phone && place === 'older' && added && !flipped && listEl.querySelector('.wm-older')) {
      // wide list: the older page goes under the rows he has, so nothing on screen moves
      listEl.querySelector('.wm-older').replaceWith(...added.map(m => item(m, many)), ...[olderRow()].filter(Boolean));
      drawOlder();
      return;
    }
    const rows = state.messages.map(m => item(m, many));
    const more = olderRow();
    if (!phone) {
      const top = listEl.scrollTop;
      listEl.replaceChildren(...rows, ...[more].filter(Boolean));
      drawOlder();
      if (place === 'newest' || flipped) listEl.scrollTop = 0;
      else listEl.scrollTop = top;
      return;
    }
    rows.reverse();
    if (more) rows.unshift(more);
    listEl.replaceChildren(...rows);
    drawOlder();
    if (anchor) {
      const n = listEl.querySelector(`.wm-item[data-id="${CSS.escape(anchor.id)}"]`);
      if (n) { listEl.scrollTop += (n.getBoundingClientRect().top - listEl.getBoundingClientRect().top) - anchor.off; stick = nearEnd(); return; }
    }
    if (place === 'older') return;
    if (place === 'newest' || stick || flipped) toNewest();
  }
  // Keep the newest mail in view on a phone when the list's height changes (bars, keyboard, window size).
  new ResizeObserver(() => { if (phoneOrder && stick) listEl.scrollTop = listEl.scrollHeight; }).observe(listEl);
  function item(m, many) {
    const sent = state.folder === 'sent' || state.folder === 'drafts';
    const name = sent ? (m.to && m.to.length ? 'To ' + m.to.map(who).join(', ') : '(no recipient)') : (who(m.from) || '(unknown sender)');
    const b = el('button', null, 'wm-item wm-r2' + (m.unread ? ' unread' : '') + (state.open && state.open.id === m.id ? ' on' : ''), { type: 'button', role: 'listitem' });
    b.dataset.id = m.id;
    b.onclick = () => openMessage(m);
    const top = el('span', null, 'wm-line');
    const whenEl = el('time', when(m.date), 'wm-when', { datetime: m.date || '' });
    const meta = el('span', null, 'wm-meta');
    meta.append(whenEl, el('span', '', 'wm-udot', { 'aria-hidden': 'true' }));
    top.append(el('b', name, 'wm-from'), meta);
    const subj = el('span', m.subject || '(no subject)', 'wm-subj');
    const main = el('span', null, 'wm-itemmain');
    main.append(top, subj);
    b.setAttribute('aria-label', [m.unread ? 'Unread' : '', name, m.subject || '(no subject)', whenEl.textContent].filter(Boolean).join(', '));
    if (previewsOn()) {
      main.append(el('span', m.snippet || '', 'wm-snip'));
      if (many) main.append(el('span', m.account_email, 'wm-acct'));
    } else if (many) b.title = m.account_email || '';
    b.append(avatar(m, name), main);
    return b;
  }
  // Mail list rows (issue 52): every row has the sender's picture in one fixed slot on the left (the picture the
  // source gives, else the sender's initial in the same slot; never an app or platform mark), and the time plus one
  // white unread dot sit in a fixed zone at the right of the first line. The dot's place is kept on read rows too, so
  // every time ends at the same x and marking read or unread never moves it.
  // Only a picture the source hands over inline (data:image), so showing a row never fetches anything from outside.
  const AVATAR_PIC = /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i;
  const pictureOf = m => [m.from && m.from.avatar, m.avatar].find(x => typeof x === 'string' && AVATAR_PIC.test(x));
  const brokenPics = new Set();
  // Issue 81: the initial's colour, one of styles.css's seven tones. It comes from the address, so
  // one sender has one colour in every row and in the reader. Nobody to name (no recipient) keeps the plain circle.
  const TONES = 7;
  function setTone(box, person) {
    const id = String((person && (person.email || person.name)) || '').trim().toLowerCase();
    if (!id) return;
    let h = 2166136261;
    for (const c of id) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
    box.dataset.tone = h % TONES;
  }
  function avatar(m, name) {
    const outgoing = state.folder === 'sent' || state.folder === 'drafts';
    return face(outgoing ? null : pictureOf(m), name.replace(/^To /, ''), outgoing ? (m.to || [])[0] : m.from);
  }
  // The one round picture of a person, in a list row and in the phone reader: the picture, else the coloured initial.
  function face(pic, name, person) {
    const box = el('span', null, 'wz-tile wm-avatar', { 'aria-hidden': 'true' });
    const letter = () => { box.textContent = initial(name); setTone(box, person); };
    if (!pic) { letter(); return box; }
    const img = el('img', null, 'wm-apic', { src: pic, alt: '', decoding: 'async' });
    img.onerror = () => { brokenPics.add(pic); img.remove(); letter(); };
    box.append(img);
    return box;
  }
  function readRow(row) {
    row.classList.remove('unread');
    if (row.hasAttribute('aria-label')) row.setAttribute('aria-label', row.getAttribute('aria-label').replace(/^Unread, /, ''));
  }

  // ---------- reader ----------
  let frameObserver = null;
  function markOpen() {
    for (const n of listEl.querySelectorAll('.wm-item')) n.classList.toggle('on', !!(state.open && n.dataset.id === state.open.id));
  }
  function closeReader() {
    const was = state.open && listEl.querySelector('.wm-item.on');
    state.open = null;
    if (frameObserver) { frameObserver.disconnect(); frameObserver = null; }
    setView('list');
    markOpen();
    // Empty the pane after it has slid away (phone) so the list underneath never jumps.
    setTimeout(() => { if (state.view === 'list') { reader.replaceChildren(); dropFiles(); } }, 260);
    if (was) try { was.focus({ preventScroll: true }); } catch (_) {}
  }
  async function openMessage(m, images) {
    state.open = { id: m.id, account: m.account, summary: m };
    markOpen();
    setView('reader');
    reader.replaceChildren(el('div', 'Opening…', 'wm-loading'));
    let v;
    try {
      v = await api(`api/message?${new URLSearchParams({ account: m.account, id: m.id, images: images ? '1' : '0' })}`);
    } catch (e) {
      reader.replaceChildren(el('div', null, 'wz-empty'));
      reader.firstChild.append(el('strong', 'This message did not open'), el('p', e.message));
      return;
    }
    if (!state.open || state.open.id !== m.id) return;
    state.open.full = v;
    renderReader(m, v);
    if (m.unread && state.folder !== 'drafts') {
      m.unread = false;
      const row = listEl.querySelector(`.wm-item[data-id="${CSS.escape(m.id)}"]`);
      if (row) readRow(row);
      api('api/update', { account: m.account, id: m.id, read: true }).then(() => readOne(m)).catch(() => {});
    }
  }
  // One reader for every width. With the message over the list (issue 82), styles.css shows
  // the .wm-cr parts (one sender row, one pictures line, More) and hides the .wm-std ones; otherwise the other way round.
  function renderReader(m, v) {
    dropFiles();
    const msg = v.message;
    const bar = el('div', null, 'wm-rbar');
    bar.append(button('‹ Back', closeReader, 'wm-icon wm-back', { 'aria-label': 'Back to the list' }));
    bar.append(el('span', null, 'wm-grow'));
    const x = button('', closeReader, 'wm-icon wm-close', { 'aria-label': 'Close', title: 'Close (Esc)' });
    x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    // Phone: Reply, Archive and Delete also sit in a bottom bar under his thumb; the copies above hide there.
    const thumb = el('div', null, 'wm-rbb');
    const cell = (label, icon, fn, cls = '') => { const c = button('', fn, ('wm-bcell ' + cls).trim()); c.innerHTML = icon; c.append(el('span', label)); thumb.append(c); return c; };
    const extra = [];  // [label, action]: what More holds
    if (state.folder === 'drafts') {
      const edit = () => compose({ mode: 'draft', from: m.account, msg });
      bar.append(button('Edit and send', edit, 'wz-button wm-dup wm-std'));
      cell('Edit and send', ICON.edit, edit);
    } else {
      const reply = () => compose({ mode: 'reply', from: m.account, msg });
      const all = () => compose({ mode: 'all', from: m.account, msg });
      const forward = () => compose({ mode: 'forward', from: m.account, msg });
      bar.append(button('Reply', reply, 'wz-button wm-dup wm-std'),
        button('Reply all', all, 'wz-button secondary wm-std'),
        button('Forward', forward, 'wz-button secondary wm-std'));
      cell('Reply', ICON.reply, reply);
      const account = mailAccounts().find(a => a.key === m.account);
      if (alsoOn(msg, account ? account.email : msg.account_email).length) extra.push(['Reply all', all]);
      extra.push(['Forward', forward]);
    }
    const more = el('div', null, 'wm-ractions wm-std');
    if (canArchive()) {
      const archive = () => archiveIt(m);
      more.append(button('Archive', archive, 'wz-chip wm-dup'));
      cell('Archive', ICON.archive, archive);
    }
    let del = null;
    if (state.folder === 'trash') {
      const back = () => change(m, { trashed: false }, 'Moved to Inbox', { trashed: true });
      more.append(button('Move to Inbox', back, 'wz-chip wm-dup'));
      cell('To Inbox', ICON.inbox, back);
    } else {
      del = () => change(m, { trashed: true }, 'Moved to Trash', { trashed: false });
      more.append(button('Delete', del, 'wz-chip wm-dup'));
      cell('Delete', ICON.trash, del, 'wm-std');
    }
    if (state.folder !== 'drafts') {
      const unread = () => markUnread(m);
      more.append(button('Mark unread', unread, 'wz-chip'));
      extra.push(['Mark unread', unread]);
    }
    // Reply in chat: this email as context in an unsent Chats draft to the owner's agent. Named apart from the
    // email Reply above. In this row so it shows at every width without crowding the phone bar; shown only on
    // shells that have the shared draft (older Wizards just don't show it).
    if (v.context && typeof window.WizardApp?.nav?.openContextDraft === 'function') {
      const chat = () => replyInChat(v.context);
      more.append(button('Reply in chat', chat, 'wz-chip wm-chat'));
      extra.push(['Reply in chat', chat]);
    }
    if (del) extra.push(['Delete', del]);
    cell('More', ICON.more, () => moreSheet(extra), 'wm-cr').setAttribute('aria-haspopup', 'dialog');
    const head = el('header', null, 'wm-rhead');
    head.append(el('h2', msg.subject || '(no subject)', 'wm-rsubj'));
    const from = el('div', null, 'wm-rfrom wm-std');
    const tile = el('span', initial(who(msg.from)), 'wz-tile', { 'aria-hidden': 'true' });
    const pic = [pictureOf(msg), pictureOf(m)].find(p => p && !brokenPics.has(p));
    if (!pic) setTone(tile, msg.from);  // a sender with a picture keeps the plain tile here
    from.append(tile);
    const lines = el('div', null, 'wm-rpeople');
    const sender = el('b', who(msg.from) || '(unknown sender)');
    lines.append(sender);
    if (msg.from && msg.from.email && msg.from.name) lines.append(el('small', msg.from.email, 'wm-addr'));
    const to = [...(msg.to || []), ...(msg.cc || [])].map(who).filter(Boolean);
    const mine = [...(msg.to || []), ...(msg.cc || [])].some(p => (p.email || '').toLowerCase() === msg.account_email);
    lines.append(el('small', (to.length ? 'To ' + to.join(', ') : '') + (msg.account_email && !mine && mailAccounts().length > 1 ? `  ·  in ${msg.account_email}` : ''), 'wm-rto'));
    from.append(lines, el('time', when(msg.date, true), 'wm-rwhen', { datetime: msg.date || '' }));
    head.append(from, ...senderRow(msg, pic), more);
    const body = el('div', null, 'wm-rbody');
    if (v.images_blocked && !v.images_shown) {
      const why = 'Pictures from the internet are hidden, so the sender can\'t see that you opened this.';
      const show = () => openMessage(m, true);
      const note = el('div', null, 'wm-imgnote wm-std');
      note.append(el('span', why), button('Show pictures', show, 'wz-button secondary small'));
      const line = el('div', null, 'wm-picline wm-cr');
      const about = el('p', why, 'wm-picwhy');
      const hidden = opener('wm-pichid', about);
      hidden.innerHTML = ICON.nopics;
      hidden.append(el('span', 'Pictures hidden'));
      hidden.insertAdjacentHTML('beforeend', ICON.chevron);
      line.append(hidden, button('Show pictures', show, 'wm-picshow'), about);
      body.append(note, line);
    }
    const files = attachmentFiles(m, msg);
    if (v.html) body.append(htmlFrame(v.html, v.images_shown, files));
    else body.append(el('div', msg.body_text || '', 'wm-text'));
    if (msg.truncated) body.append(el('p', 'This message is long; the end is cut off.', 'muted'));
    if (msg.attachments && msg.attachments.length) body.append(attachmentList(m, msg, v.html || '', files));
    bar.append(x);
    reader.replaceChildren(bar, head, body, thumb);
    reader.scrollTop = 0;
  }
  // A button that opens and closes `box`, which starts closed.
  function opener(cls, box) {
    box.hidden = true;
    const b = button('', () => { box.hidden = !box.hidden; b.setAttribute('aria-expanded', String(!box.hidden)); }, cls, { 'aria-expanded': 'false' });
    return b;
  }
  // The phone reader's one sender row (issue 82), and what a tap on it opens: full addresses, date and account.
  function senderRow(msg, pic) {
    const name = who(msg.from) || '(unknown sender)';
    const box = el('dl', null, 'wm-rdetails wm-cr');
    const full = p => p.name && p.email ? `${p.name} <${p.email}>` : who(p);
    const line = (label, values) => {
      const list = values.filter(Boolean);
      if (!list.length) return;
      const dd = el('dd');
      dd.append(...list.map(t => el('div', t)));
      box.append(el('dt', label), dd);
    };
    line('From', [full(msg.from || {})]);
    line('To', (msg.to || []).map(full));
    line('Cc', (msg.cc || []).map(full));
    line('Date', [when(msg.date, true)]);
    line('Account', [msg.account_email]);
    const row = opener('wm-rsum wm-cr', box);
    row.append(face(pic, name, msg.from), el('b', name));
    row.insertAdjacentHTML('beforeend', ICON.chevron);
    row.append(el('time', when(msg.date), 'wm-rwhen', { datetime: msg.date || '' }));
    return [row, box];
  }
  // Everything but the bar's own actions. A mail that was made to fit (issue 80) also offers its other layout here.
  function moreSheet(items) {
    const list = el('div', null, 'wz-list');
    const add = (label, fn, sub) => {
      const main = el('span', null, 'wz-main');
      main.append(el('b', label));
      if (sub) main.append(el('small', sub));
      const r = button('', () => { closeSheet(); fn(); }, 'wz-row');
      r.append(main);
      list.append(r);
    };
    for (const [label, fn] of items) add(label, fn);
    const fit = reader.querySelector('.wm-fitnote:not([hidden])');
    if (fit) add(fit.querySelector('button').textContent, () => fit.querySelector('button').click(), fit.querySelector('span').textContent);
    openSheet('More', list);
  }
  // Synchronous inside the tap (user activation): the context came with the message, nothing is fetched here.
  function replyInChat(ctx) {
    try {
      const receipt = window.WizardApp.nav.openContextDraft(ctx);
      if (!receipt || receipt.kind !== 'unsent-draft' || receipt.sent !== false) throw new Error('Could not confirm an unsent draft. Nothing was sent.');
      say('Draft opened in Chats with this email attached. Nothing sent.');
    } catch (e) {
      say(e && e.message === 'Context draft unavailable' ? 'Reload Wizard (refresh the whole page) to turn on Reply in chat. Nothing sent.'
        : (e && e.message) || 'Could not open Chats. Nothing sent.');
    }
  }
  // ---------- attachments (#32): photos show in the reader, files save with a tap ----------
  // Pictures the browser can show; anything else is offered as a file to save. The bytes always come as a download
  // (api/attachment), and a picture is only ever shown from a Blob typed as one of these, never as the sender said.
  const PICTURE = /^image\/(jpeg|pjpeg|png|gif|webp|avif|bmp|heic|heif)$/;
  let fileUrls = [];
  function dropFiles() { for (const u of fileUrls) URL.revokeObjectURL(u); fileUrls = []; }
  function attachmentFiles(m, msg) {
    // One loader per file of this email: each is fetched at most once while the email is open.
    const byPart = new Map(), byCid = new Map();
    const all = [...(msg.attachments || []), ...(msg.inline_parts || [])];
    for (const a of all) {
      if (!a || !a.part) continue;
      const mime = String(a.mime || '').toLowerCase();
      const f = { ...a, mime, picture: PICTURE.test(mime), url: null };
      f.load = () => f.url ? Promise.resolve(f.url) : (f.loading = f.loading || fetchFile(m, f).then(u => (f.url = u)));
      byPart.set(a.part, f);
      if (a.content_id) byCid.set(String(a.content_id).toLowerCase(), f);
    }
    return { byPart, byCid };
  }
  async function fetchFile(m, f) {
    const q = new URLSearchParams({ account: m.account, id: m.id, part: f.part });
    const r = await fetch(`api/attachment?${q}`, { credentials: 'same-origin', headers: { 'X-Wizard-Request': 'mail' } });
    if (!r.ok) {
      const v = await r.json().catch(() => ({}));
      throw new Error((v.error && v.error.message) || 'Mail could not open that file.');
    }
    const raw = await r.blob();
    const blob = new Blob([raw], { type: f.picture ? f.mime : 'application/octet-stream' });
    const u = URL.createObjectURL(blob);
    fileUrls.push(u);
    return u;
  }
  function fileSize(n) { return n ? (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`) : ''; }
  function cidsIn(html) {
    const out = new Set();
    for (const x of html.matchAll(/data-cid="([^"]*)"/g)) out.add(x[1].replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').toLowerCase());
    return out;
  }
  function saveFile(f) {
    say(`Saving ${f.name}…`);
    f.load().then(u => {
      // A detached link: the browser's own download, under the file's name.
      const a = document.createElement('a');
      a.href = u; a.download = f.name || 'file'; a.rel = 'noopener';
      a.click();
    }, e => say(e.message));
  }
  function viewPictures(list, i) {
    const items = list.filter(f => f.url).map(f => ({ url: f.url, kind: 'image', name: f.name || '', mime: f.mime }));
    const at = Math.max(0, items.findIndex(x => x.url === list[i].url));
    try { if (window.WizardApp?.media?.view && window.WizardApp.media.view(items, at) === true) return; } catch (_) {}
    // Outside Wizard (or an older shell): a plain full-size view with Download.
    const f = list[i];
    const shade = el('div', null, 'wm-viewer', { role: 'dialog', 'aria-label': f.name || 'Picture' });
    const img = el('img', null, null, { src: f.url, alt: f.name || '' });
    const close = () => { shade.remove(); removeEventListener('keydown', esc, true); };
    const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const tools = el('div', null, 'wm-viewer-bar');
    tools.append(button('Download', () => saveFile(f), 'wz-button secondary small'), button('Close', close, 'wz-button small'));
    shade.append(img, tools);
    shade.addEventListener('click', e => { if (e.target === shade) close(); });
    addEventListener('keydown', esc, true);
    document.body.append(shade);
  }
  function attachmentList(m, msg, html, files) {
    const box = el('div', null, 'wm-files');
    const shown = cidsIn(html);
    const pictures = [], chips = el('ul', null, 'wm-att');
    for (const a of msg.attachments) {
      const f = a && a.part ? files.byPart.get(a.part) : null;
      const label = `${a.name}${a.size ? ` · ${fileSize(a.size)}` : ''}`;
      if (!f) { chips.append(el('li', `📎 ${label}`)); continue; }  // an older source app: name only
      if (f.content_id && shown.has(String(f.content_id).toLowerCase())) continue;  // already in place in the email
      if (f.picture) { pictures.push(f); continue; }
      const li = el('li');
      li.append(button(`📎 ${label}`, () => saveFile(f), 'wm-file', { title: `Save ${a.name}` }));
      chips.append(li);
    }
    if (pictures.length) {
      const strip = el('div', null, 'wm-pics');
      pictures.forEach((f, i) => {
        const tile = button('', () => f.url && viewPictures(pictures, i), 'wm-pic', { 'aria-label': `Open ${f.name} full size`, title: f.name });
        tile.append(el('span', `Loading ${f.name}…`, 'wm-pic-wait'));
        strip.append(tile);
        f.load().then(u => {
          const img = el('img', null, null, { src: u, alt: f.name || '' });
          img.onerror = () => tile.replaceChildren(el('span', `📎 ${f.name} · this picture can't be shown here; tap to save it`, 'wm-pic-wait'));
          img.onload = () => tile.classList.add('ready');
          tile.replaceChildren(img);
          tile.onclick = () => (tile.classList.contains('ready') ? viewPictures(pictures, i) : saveFile(f));
        }, e => {
          tile.replaceChildren(el('span', `📎 ${f.name}: ${e.message}`, 'wm-pic-wait'));
          tile.onclick = () => saveFile(f);
        });
      });
      box.append(strip);
    }
    if (chips.childNodes.length) box.append(chips);
    return box;
  }
  function fillCids(doc, files, fit) {
    // Pictures that came with the email, placed in its text as cid: (the sanitizer leaves data-cid, no address).
    for (const img of doc.querySelectorAll('img[data-cid]')) {
      const f = files && files.byCid.get(String(img.getAttribute('data-cid') || '').toLowerCase());
      if (!f || !f.picture) continue;
      f.load().then(u => {
        img.addEventListener('load', fit);
        img.src = u;
        img.setAttribute('data-opens', '');
        img.addEventListener('click', () => viewPictures([f], 0));
      }, () => {});
    }
  }
  function htmlFrame(html, images, files) {
    // No scripts, no forms, no top navigation; same-origin only so this page can size the frame to its content.
    // blob: is only ever this page's own copy of a picture that came with the email (fillCids).
    const csp = `default-src 'none'; img-src data: blob:${images ? ' https:' : ''}; style-src 'unsafe-inline'; font-src data:`;
    const frame = el('iframe', null, 'wm-frame', { title: 'Message', sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox', referrerpolicy: 'no-referrer' });
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">` +
      '<meta name="referrer" content="no-referrer"><base target="_blank"><style>html{color-scheme:light}body{margin:0;padding:18px 20px;background:Canvas;color:CanvasText;' +
      'font:0.9375rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:break-word}img{max-width:100%;height:auto}table{max-width:100%!important}' +
      'pre{white-space:pre-wrap}.wm-alt{display:inline-block;opacity:.6;font-size:.85em;border:1px dashed GrayText;padding:0 .3em;border-radius:3px}img[data-opens]{cursor:zoom-in}</style></head><body>' +
      html +
      // Last, so it beats the mail's own `html,body{height:100%;overflow:hidden}`: the page grows with its content (#18).
      '<style>html,body{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important}</style></body></html>';
    // The box holds the reader's layout while the frame is measured, so the reader never jumps or loses its scroll.
    const box = el('div', null, 'wm-framebox');
    box.append(frame);
    // A mail wider than the reader is made to fit (readerfit.js, #80). When that changed the sender's design, this line
    // offers the original, which then scrolls sideways in its own box.
    const note = el('div', null, 'wm-imgnote wm-fitnote wm-std');
    const noteText = el('span');
    const swap = button('', () => { original = !original; lay(); }, 'wz-button secondary small');
    note.append(noteText, swap);
    note.hidden = true;
    let original = false, width = 0, fitted = 0, queued = false, lay = () => {};
    frame.addEventListener('load', () => {
      const doc = frame.contentDocument;
      if (!doc) return;
      const size = () => {
        const h = frameHeight(frame, box);
        if (h && frame.style.height !== h + 'px') frame.style.height = h + 'px';
      };
      lay = () => {
        width = box.clientWidth;
        if (!width || !doc.body) return;
        box.classList.toggle('wm-original', original);
        frame.style.width = original ? Math.max(width, 700) + 'px' : '';
        if (original) {
          WizardMailFit.undo(doc);
          void frame.offsetWidth;
          frame.style.width = Math.max(width, 700, doc.documentElement.scrollWidth) + 'px';
        } else {
          void frame.offsetWidth;   // Safari gives the mail its new width only when this page is laid out
          const how = WizardMailFit.fit(doc);
          note.hidden = how !== 'stacked' && how !== 'simple';
        }
        noteText.textContent = original ? 'This is the original.' + (box.scrollWidth > width ? ' Scroll sideways to see all of it.' : '') : 'This email was too wide, so its layout was changed to fit.';
        swap.textContent = original ? 'Fit to screen' : 'Show original';
        size();
        fitted = doc.documentElement.clientWidth;
      };
      // On the next frame, once: many pictures can arrive together, and a picture has its size only once it is here.
      const again = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; if (frame.contentDocument === doc) lay(); });
      };
      const fit = () => { if (box.clientWidth !== width || doc.documentElement.clientWidth !== fitted) again(); else size(); };
      lay();
      if (frameObserver) frameObserver.disconnect();
      frameObserver = new ResizeObserver(fit);
      frameObserver.observe(box);
      frameObserver.observe(doc.documentElement);
      if (doc.body) frameObserver.observe(doc.body);
      for (const img of doc.images) img.addEventListener('load', again);
      doc.addEventListener('toggle', again, true);   // a <details> opened: its text was not measured yet
      fillCids(doc, files, again);
    });
    const out = document.createDocumentFragment();
    out.append(note, box);
    return out;
  }
  // The mail's full height, measured with the frame squeezed to 1px so that mail sized to the window (100%, 100vh,
  // centred) shows its natural height instead of the frame's, and never grows without end. Content the mail pins
  // (position: fixed/absolute) or scrolls inside its own box is counted too, so nothing below it is cut off (#18).
  function frameHeight(frame, box) {
    const doc = frame.contentDocument;
    if (!doc || !doc.documentElement) return 0;
    const was = frame.style.height;
    box.style.minHeight = box.offsetHeight + 'px';
    frame.style.minHeight = '0';
    frame.style.height = '1px';
    let h = Math.max(doc.documentElement.scrollHeight, doc.body ? doc.body.scrollHeight : 0);
    if (doc.body) {
      const top = doc.documentElement.getBoundingClientRect().top;
      const all = doc.body.getElementsByTagName('*');
      let low = 0;
      for (let i = 0; i < all.length && i < 5000; i++) {
        const r = all[i].getBoundingClientRect();
        if (r.height) low = Math.max(low, r.bottom - top);
      }
      const pad = parseFloat(doc.defaultView.getComputedStyle(doc.body).paddingBottom) || 0;
      h = Math.max(h, Math.ceil(low ? low + pad : 0), Math.ceil(doc.body.getBoundingClientRect().bottom - top));
    }
    frame.style.height = was;
    frame.style.minHeight = '';
    box.style.minHeight = '';
    return Math.max(120, h);
  }

  // ---------- changes (each one leaves the message and offers Undo) ----------
  async function change(m, flags, done, undoFlags) {
    const at = state.messages.indexOf(m);
    state.messages = state.messages.filter(x => x !== m);
    renderList();
    if (state.open && state.open.id === m.id) closeReader();
    try {
      const out = await api('api/update', { account: m.account, id: m.id, ...flags });
      const id = out.id || m.id;
      readOne(m);
      if (state.folder === 'drafts') loadDrafts();
      say(done, async () => {
        try {
          await api('api/update', { account: m.account, id, ...undoFlags });
          state.messages.splice(Math.max(0, at), 0, { ...m, id });
          renderList();
          refreshBadge(true);
        } catch (e) { say(e.message); }
      });
    } catch (e) {
      state.messages.splice(Math.max(0, at), 0, m);
      renderList();
      say(e.message);
    }
  }
  function canArchive() { return !['archive', 'trash', 'drafts', 'sent'].includes(state.folder); }
  function archiveIt(m) { return change(m, { archived: true }, 'Archived', { archived: false }); }
  async function markUnread(m) {
    m.unread = true;
    renderList();
    closeReader();
    unreadLocal(m, true);
    try { await api('api/update', { account: m.account, id: m.id, read: false }); say('Marked unread'); refreshBadge(true); }
    catch (e) { say(e.message); }
  }
  // Swipe right on a row: read <-> unread, with Undo.
  async function toggleRead(m, undoing) {
    const read = m.unread;
    const set = unread => {
      m.unread = unread;
      const row = listEl.querySelector(`.wm-item[data-id="${CSS.escape(m.id)}"]`);
      if (row) row.replaceWith(item(m, mailAccounts().length > 1 && state.scope === 'all'));
      unreadLocal(m, unread);
    };
    set(!read);
    try {
      await api('api/update', { account: m.account, id: m.id, read });
      if (!undoing) say(read ? 'Marked read' : 'Marked unread', () => toggleRead(m, true));
      refreshBadge(true);
    } catch (e) { set(read); say(e.message); }
  }

  // Mark all as read (top centre): every unread message in what the list shows (account scope, folder, search) is
  // marked read at Gmail / Outlook, not only the loaded rows. One tap, no question; Undo in the toast.
  let marking = false;
  async function markAll() {
    if (marking) return;
    const btn = $('.wm-markall');
    const scope = { account: state.scope, folder: state.folder, q: state.q };
    const before = state.messages.filter(m => m.unread);
    marking = true;
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = 'Marking…';
    for (const m of before) { m.unread = false; unreadLocal(m, false); }
    renderList();
    try {
      const v = await markAllRun(scope, btn);
      const n = v.count || 0;
      const left = (v.failed || []).length;
      const changed = v.changed || [];
      if (!n && !left) say('Nothing unread here.');
      else {
        let text = n === 1 ? 'Marked 1 as read' : `Marked ${n} as read`;
        if (left) text += ` · ${left} did not change`;
        if (v.more) text += ' · tap again for the rest';
        say(text, changed.length ? () => undoMarkAll(changed) : null);
      }
      if (v.errors && v.errors.length) setTimeout(() => say(v.errors[0].message), 6200);
      refreshBadge(true);
    } catch (e) {
      for (const m of before) m.unread = true;
      renderList();
      say(e.message);
    } finally {
      marking = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = 'Mark all as read';
    }
  }
  // Runs in the background at Mail; the button says how far it got ("Marking 120 of 500…") so it never looks frozen.
  async function markAllRun(scope, btn) {
    let job = await api('api/mark-all-read', { ...scope, background: true });
    if (!job || !job.id) return job;   // answered at once
    for (;;) {
      if (job.state === 'done') return job.result || {};
      if (job.state === 'failed') {
        const e = new Error((job.error && job.error.message) || 'Mail could not do that.');
        e.code = job.error && job.error.code; throw e;
      }
      btn.textContent = markLabel(job);
      await new Promise(r => setTimeout(r, 400));
      job = await api('api/mark-all-read?job=' + encodeURIComponent(job.id));
    }
  }
  function markLabel(job) {
    if (job.phase === 'marking' && job.total) return `Marking ${job.done || 0} of ${job.total}…`;
    if (job.done) return `Finding unread… ${job.done}`;
    return 'Marking…';
  }
  async function undoMarkAll(changed) {
    try {
      await api('api/mark-read', { items: changed, read: false });
      const keys = new Set(changed.map(c => `${c.account}|${c.id}`));
      for (const m of state.messages) if (keys.has(`${m.account}|${m.id}`)) m.unread = true;
      renderList();
      say(changed.length === 1 ? '1 is unread again' : `${changed.length} are unread again`);
      refreshBadge(true);
    } catch (e) { say(e.message); }
  }

  // ---------- compose ----------
  const EMAIL = /^[^@\s<>,;"]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}$/;
  function parseAddresses(text) {
    const out = [], bad = [];
    for (const part of String(text || '').split(/[,;\n]/)) {
      const t = part.trim();
      if (!t) continue;
      const m = t.match(/<([^>]+)>/);
      const a = (m ? m[1] : t).trim();
      (EMAIL.test(a) ? out : bad).push(a);
    }
    return { out, bad };
  }
  function quote(msg) {
    const text = String(msg.body_text || '').split('\n').map(l => '> ' + l).join('\n');
    return `\n\nOn ${when(msg.date, true)}, ${who(msg.from)} wrote:\n${text}`;
  }
  // Who Reply all adds to a plain reply: everyone on the mail but the sender and this account.
  function alsoOn(msg, me) {
    return [...(msg.to || []), ...(msg.cc || [])].map(p => p.email).filter(e => e && e.toLowerCase() !== me && e !== (msg.from || {}).email);
  }
  const MAX_FILES = 10, MAX_BYTES = 18 * 1048576;  // what the Google/Microsoft apps take on one draft
  let unsent = null;  // the open composer's message line once he changed something there: a tapped link must not replace it
  function compose(opts = {}) {
    const accounts = mailAccounts();
    if (!accounts.length) return connect();
    const msg = opts.msg || {};
    const fromKey = opts.from || (state.scope !== 'all' ? state.scope : accounts[0].key);
    const me = (accounts.find(a => a.key === fromKey) || accounts[0]).email;
    let to = [], cc = [], subject = '', body = '', replyTo = null, title = 'New message';
    const sourceOf = key => key.split(':')[0];
    if (opts.mode === 'reply' || opts.mode === 'all') {
      title = opts.mode === 'all' ? 'Reply all' : 'Reply';
      replyTo = msg.id;
      to = msg.from && msg.from.email ? [msg.from.email] : [];
      if (opts.mode === 'all') {
        cc = alsoOn(msg, me);
      }
      subject = /^re:/i.test(msg.subject || '') ? msg.subject : `Re: ${msg.subject || ''}`.trim();
      // Outlook adds the quoted message to a reply itself; Gmail drafts carry what we write.
      if (sourceOf(fromKey) === 'google' || sourceOf(fromKey) === 'imap') body = quote(msg);  // IMAP drafts carry what we write too
    } else if (opts.mode === 'forward') {
      title = 'Forward';
      subject = /^fwd?:/i.test(msg.subject || '') ? msg.subject : `Fwd: ${msg.subject || ''}`.trim();
      body = `\n\n---------- Forwarded message ----------\nFrom: ${who(msg.from)} <${(msg.from || {}).email || ''}>\nDate: ${when(msg.date, true)}\n` +
        `Subject: ${msg.subject || ''}\nTo: ${(msg.to || []).map(p => p.email).join(', ')}\n\n${msg.body_text || ''}`;
    } else if (opts.mode === 'draft') {
      title = 'Draft';
      to = (msg.to || []).map(p => p.email); cc = (msg.cc || []).map(p => p.email);
      subject = msg.subject || ''; body = msg.body_text || '';
    }
    const form = el('form', null, 'wm-compose', { autocomplete: 'off' });
    const field = (label, input) => { const w = el('label', null, 'wm-cfield'); w.append(el('span', label), input); return w; };
    let fromSel = null;
    if (accounts.length > 1) {
      fromSel = el('select', null, 'wz-field', { 'aria-label': 'From' });
      for (const a of accounts) { const o = el('option', a.email, null, { value: a.key }); if (a.key === fromKey) o.selected = true; fromSel.append(o); }
      if (replyTo) fromSel.disabled = true;
      form.append(field('From', fromSel));
    }
    const toIn = el('input', null, 'wz-field', { type: 'text', inputmode: 'email', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'To' }); toIn.value = to.join(', ');
    const ccIn = el('input', null, 'wz-field', { type: 'text', inputmode: 'email', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Cc' }); ccIn.value = cc.join(', ');
    const bccIn = el('input', null, 'wz-field', { type: 'text', inputmode: 'email', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Bcc' });
    const subIn = el('input', null, 'wz-field', { type: 'text', maxlength: '300', 'aria-label': 'Subject' }); subIn.value = subject;
    const bodyIn = el('textarea', null, 'wz-field wm-cbody', { rows: '10', 'aria-label': 'Message' }); bodyIn.value = body;
    const ccRow = field('Cc', ccIn), bccRow = field('Bcc', bccIn);
    ccRow.hidden = !cc.length; bccRow.hidden = true;
    const toggles = el('div', null, 'wm-ctoggles');
    if (!cc.length) toggles.append(button('Cc', e => { ccRow.hidden = false; e.target.remove(); ccIn.focus(); }, 'wz-chip'));
    toggles.append(button('Bcc', e => { bccRow.hidden = false; e.target.remove(); bccIn.focus(); }, 'wz-chip'));
    form.append(field('To', toIn), ccRow, bccRow, toggles, field('Subject', subIn), bodyIn);
    // Attachments: the draft's own files (Draft edit) or the original's (Forward) come along as chips; Attach adds more.
    // Kept files stay at the source (draft_id / attachments_from); only new files travel as base64.
    const files = [];
    const keptFrom = opts.mode === 'draft' ? 'draft' : opts.mode === 'forward' ? 'forward' : null;
    if (keptFrom) for (const a of msg.attachments || []) if (a && a.name) files.push({ name: a.name, size: a.size || 0, kept: true });
    if (fromSel && (files.length || (opts.mode === 'draft' && msg.draft_id))) fromSel.disabled = true;  // kept files and the draft live in this account
    const picker = el('input', null, null, { type: 'file', multiple: '', hidden: '', 'aria-hidden': 'true', tabindex: '-1' });
    const attachBtn = button('Attach', () => picker.click(), 'wz-chip wm-attach', { 'aria-label': 'Attach files' });
    attachBtn.prepend(el('span', '📎', null, { 'aria-hidden': 'true' }));
    const chips = el('ul', null, 'wm-cfiles', { 'aria-label': 'Attachments' });
    const outlookNote = el('p', 'Outlook accounts take files up to 3 MB each.', 'wm-cnote');
    const attachRow = el('div', null, 'wm-cattach');
    attachRow.append(attachBtn, picker, chips);
    const accountNow = () => (fromSel ? fromSel.value : fromKey);
    const showNote = () => { outlookNote.hidden = sourceOf(accountNow()) !== 'microsoft'; };
    if (fromSel) fromSel.addEventListener('change', showNote);
    showNote();
    function drawFiles() {
      chips.replaceChildren(...files.map(f => {
        const li = el('li', null, 'wz-chip wm-cfile' + (f.reading ? ' wm-reading' : ''));
        li.append(el('span', f.name, 'wm-cfname'), el('small', f.reading ? 'Reading…' : fileSize(f.size)));
        li.append(button('✕', () => { files.splice(files.indexOf(f), 1); dirty(); drawFiles(); }, 'wm-cfx', { 'aria-label': `Remove ${f.name}` }));
        return li;
      }));
    }
    function fileSize(n) { return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`; }
    function addFiles(list) {
      const picked = Array.from(list || []);
      if (!picked.length) return;
      msgLine.textContent = '';
      const microsoft = sourceOf(accountNow()) === 'microsoft';
      for (const file of picked) {
        const total = files.reduce((n, f) => n + (f.size || 0), 0);
        if (files.length >= MAX_FILES) { msgLine.textContent = `At most ${MAX_FILES} attachments on one email.`; break; }
        if (microsoft && file.size > 3 * 1048576) { msgLine.textContent = `${file.name} is over 3 MB: Outlook accounts take files up to 3 MB each for now.`; continue; }
        if (total + file.size > MAX_BYTES) { msgLine.textContent = `${file.name} doesn't fit: attachments can be 18 MB together.`; continue; }
        const f = { name: file.name || 'file', mime: file.type || '', size: file.size, reading: true };
        files.push(f);
        f.ready = new Promise(done => {
          const r = new FileReader();
          // done() first: a redraw that throws must never leave Save/Send waiting on this file (#47).
          r.onload = () => { const url = String(r.result || ''); f.base64 = url.slice(url.indexOf(',') + 1); f.reading = false; done(); drawFiles(); };
          r.onerror = r.onabort = () => { done(); const i = files.indexOf(f); if (i >= 0) files.splice(i, 1); msgLine.textContent = `${f.name} could not be read. Try again.`; drawFiles(); };
          r.readAsDataURL(file);
        });
      }
      dirty();
      drawFiles();
    }
    picker.addEventListener('change', () => { addFiles(picker.files); picker.value = ''; });
    form.addEventListener('dragover', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault(); });
    form.addEventListener('drop', e => { if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
    drawFiles();
    form.append(attachRow, outlookNote);
    const msgLine = el('p', '', 'wm-cmsg', { role: 'alert' });
    const send = el('button', 'Send', 'wz-button', { type: 'submit' });
    const save = button('Save draft', () => submit(false), 'wz-button secondary');
    const acts = el('div', null, 'wz-actions'); acts.append(save, send);
    // IMAP accounts (wizard-mail#75) have no outgoing server here: the draft goes to the mailbox's own Drafts folder.
    const imapNote = el('p', 'This account is connected with IMAP: Mail saves your draft in its Drafts folder. Send it from your usual mail app.', 'wm-cnote wm-imapnote');
    const imapOnly = () => sourceOf(accountNow()) === 'imap';
    const showSend = () => { const only = imapOnly(); send.hidden = only; imapNote.hidden = !only; save.className = only ? 'wz-button' : 'wz-button secondary'; };
    if (fromSel) fromSel.addEventListener('change', showSend);
    showSend();
    form.append(imapNote, msgLine, acts);
    let hold = null;
    const dirty = () => { unsent = msgLine; if (!hold && window.WizardApp && window.WizardApp.update) { try { hold = window.WizardApp.update.hold('unsent mail'); } catch (_) {} } };
    form.addEventListener('input', dirty);
    const release = () => { unsent = null; if (hold) { try { hold.release(); } catch (_) {} hold = null; } };
    form.onsubmit = e => { e.preventDefault(); submit(!imapOnly()); };
    async function submit(andSend) {
      const t = parseAddresses(toIn.value), c = parseAddresses(ccIn.value), b = parseAddresses(bccIn.value);
      const bad = [...t.bad, ...c.bad, ...b.bad];
      if (bad.length) { msgLine.textContent = `Check this address: ${bad[0]}`; return; }
      if (!t.out.length && !replyTo) { msgLine.textContent = 'Add someone to send it to.'; toIn.focus(); return; }
      const account = fromSel ? fromSel.value : fromKey;
      send.disabled = save.disabled = attachBtn.disabled = true;
      unsent = msgLine;  // on its way: a tapped link waits for it too
      const fresh = files.filter(f => !f.kept);
      msgLine.textContent = (andSend ? 'Sending…' : 'Saving…') + (fresh.length ? ` (${fresh.length === 1 ? '1 file' : fresh.length + ' files'})` : '');
      try {
        await Promise.all(fresh.map(f => f.ready));
        const payload = { account, to: t.out, cc: c.out, bcc: b.out, subject: subIn.value, body: bodyIn.value, reply_to_id: replyTo };
        const live = files.filter(f => !f.kept && f.base64 != null);
        if (live.length) payload.attachments = live.map(f => ({ name: f.name, mime: f.mime || undefined, base64: f.base64 }));
        const keptNames = new Set(files.filter(f => f.kept).map(f => f.name));
        const dropped = (msg.attachments || []).map(a => a && a.name).filter(n => n && !keptNames.has(n));
        // Draft edit: change the same draft in place (its files stay at the source). An older source without draft ids:
        // save a new draft that copies the old one's files, then trash the old one.
        const inPlace = opts.mode === 'draft' && msg.draft_id && account === fromKey;
        if (inPlace) { payload.draft_id = msg.draft_id; if (!b.out.length) delete payload.bcc; }  // Bcc isn't shown on a draft: keep the old one
        else if (keptFrom && keptNames.size && account === fromKey) payload.attachments_from = msg.id;
        if ((inPlace || payload.attachments_from) && dropped.length) payload.remove_attachments = dropped;
        const draft = await api('api/draft', payload);
        if (andSend) await api('api/send', { account, draft_id: draft.draft.id });
        if (opts.mode === 'draft' && msg.id && !inPlace) api('api/update', { account: fromKey, id: msg.id, trashed: true }).catch(() => {});
        release();
        closeSheet();
        say(andSend ? 'Sent.' : 'Saved in Drafts.');
        if (state.folder === 'drafts' || state.folder === 'sent') load(true); else loadDrafts();
      } catch (err) {
        msgLine.textContent = err.message;
        send.disabled = save.disabled = attachBtn.disabled = false;
      }
    }
    openSheet(title, form);
    sheet.classList.add('wm-composer');
    sheet.addEventListener('close', release, { once: true });
    if (opts.still) return;  // opened from a link to look at and send: no keyboard over Send
    (to.length ? bodyIn : toIn).focus();
    if (to.length) { bodyIn.setSelectionRange(0, 0); }
  }

  // ---------- touch: swipe a row, pull the list down ----------
  // Swipe left = Archive (where Archive exists), swipe right = read/unread; both offer Undo. Reader buttons stay the
  // visible way to do the same. Touch only: a mouse keeps plain clicks and text selection.
  const SWIPE_AT = 72;
  let swipe = null, swallowClick = false;
  listEl.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse') return;
    const row = e.target.closest('.wm-item');
    if (!row) return;
    swipe = { row, id: row.dataset.id, x: e.clientX, y: e.clientY, dx: 0, on: false, pid: e.pointerId };
  });
  listEl.addEventListener('pointermove', e => {
    if (!swipe || e.pointerId !== swipe.pid) return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; }
      if (Math.abs(dx) < 12) return;
      swipe.on = true;
      try { swipe.row.setPointerCapture(e.pointerId); } catch (_) {}
    }
    const m = state.messages.find(x => x.id === swipe.id);
    if (!m) return;
    let d = dx;
    if (d < 0 && !canArchive()) d = 0;
    if (d > 0 && state.folder === 'drafts') d = 0;
    swipe.dx = d;
    const row = swipe.row;
    row.classList.add('wm-swiping');
    row.style.transform = `translateX(${d}px)`;
    row.dataset.swipe = d < 0 ? 'archive' : d > 0 ? (m.unread ? 'read' : 'unread') : '';
    row.dataset.swipeLabel = d < 0 ? 'Archive' : m.unread ? 'Read' : 'Unread';
    row.classList.toggle('wm-armed', Math.abs(d) >= SWIPE_AT);
  });
  const endSwipe = cancel => {
    if (!swipe) return;
    const { row, id, dx, on } = swipe;
    swipe = null;
    if (!on) return;
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 350);
    row.classList.remove('wm-swiping', 'wm-armed');
    row.style.transform = '';
    delete row.dataset.swipe;
    const m = state.messages.find(x => x.id === id);
    if (cancel || !m || Math.abs(dx) < SWIPE_AT) return;
    if (dx < 0) archiveIt(m); else toggleRead(m);
  };
  listEl.addEventListener('pointerup', () => endSwipe(false));
  listEl.addEventListener('pointercancel', () => endSwipe(true));
  listEl.addEventListener('click', e => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); swallowClick = false; } }, true);

  // ---------- row menu (issue 64) ----------
  // Long-press a row (touch), right-click it (mouse) or press the Menu key / Shift+F10 on it (keyboard): a small menu
  // with Archive (where Archive exists) and Mark as read / unread, the same actions as the swipes, with the same Undo.
  // Opening or closing the menu changes nothing on the message; a plain tap still opens it.
  const PRESS_MS = 500;
  let press = null, rowMenu = null;
  function menuItems(m) {
    const out = [];
    if (canArchive()) out.push(['Archive', () => archiveIt(m)]);
    if (state.folder !== 'drafts') out.push([m.unread ? 'Mark as read' : 'Mark as unread', () => toggleRead(m)]);
    return out;
  }
  function closeRowMenu(refocus) {
    if (!rowMenu) return;
    const { box, row } = rowMenu;
    rowMenu = null;
    box.remove();
    document.removeEventListener('pointerdown', outsideMenu, true);
    listEl.removeEventListener('scroll', scrollMenu);
    removeEventListener('resize', scrollMenu);
    if (refocus && row.isConnected) row.focus();
  }
  function outsideMenu(e) {
    if (!rowMenu || rowMenu.box.contains(e.target)) return;
    closeRowMenu(false);
    // a tap that only dismisses the menu does not also open the row under it
    if (listEl.contains(e.target)) { swallowClick = true; setTimeout(() => { swallowClick = false; }, 400); }
  }
  function scrollMenu() { closeRowMenu(false); }
  function openRowMenu(row, x, y) {
    closeRowMenu(false);
    const m = state.messages.find(v => v.id === row.dataset.id);
    const items = m ? menuItems(m) : [];
    if (!items.length) return false;
    const box = el('div', null, 'wm-rowmenu', { role: 'menu', 'aria-label': `Actions for ${m.subject || '(no subject)'}` });
    for (const [label, fn] of items) {
      box.append(button(label, () => { closeRowMenu(false); fn(); }, 'wm-rowitem', { role: 'menuitem', tabindex: '-1' }));
    }
    box.addEventListener('keydown', e => {
      const all = [...box.querySelectorAll('[role=menuitem]')], i = all.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeRowMenu(true); }
      else if (e.key === 'Tab') { e.preventDefault(); closeRowMenu(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); all[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); all[all.length - 1].focus(); }
    });
    box.addEventListener('contextmenu', e => e.preventDefault());
    document.body.append(box);
    rowMenu = { box, row };
    // where he pressed (or under the row), kept inside the window
    const r = row.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    let left = x ?? r.left + 16, top = y ?? r.bottom - 4;
    left = Math.max(8, Math.min(left, innerWidth - w - 8));
    if (top + h > innerHeight - 8) top = Math.max(8, (y ?? r.top) - h);
    box.style.left = left + 'px'; box.style.top = top + 'px';
    box.querySelector('[role=menuitem]').focus({ preventScroll: true });
    document.addEventListener('pointerdown', outsideMenu, true);
    listEl.addEventListener('scroll', scrollMenu, { passive: true });
    addEventListener('resize', scrollMenu);
    return true;
  }
  listEl.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse') return;
    const row = e.target.closest('.wm-item');
    if (!row) return;
    clearTimeout(press?.timer);
    press = { row, x: e.clientX, y: e.clientY, pid: e.pointerId, fired: false };
    press.timer = setTimeout(() => {
      if (!press || press.row !== row) return;
      if (swipe && swipe.on) { press = null; return; }
      swipe = null;   // a long-press is not a swipe
      press.fired = true;
      if (openRowMenu(row, press.x, press.y)) { try { navigator.vibrate?.(8); } catch (_) {} }
    }, PRESS_MS);
  });
  listEl.addEventListener('pointermove', e => {
    if (press && !press.fired && e.pointerId === press.pid && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) { clearTimeout(press.timer); press = null; }
  });
  const endPress = () => {
    if (!press) return;
    clearTimeout(press.timer);
    if (press.fired) { swallowClick = true; setTimeout(() => { swallowClick = false; }, 400); }
    press = null;
  };
  listEl.addEventListener('pointerup', endPress);
  listEl.addEventListener('pointercancel', endPress);
  listEl.addEventListener('contextmenu', e => {
    const row = e.target.closest('.wm-item');
    if (!row) return;
    if (press && press.fired || rowMenu && rowMenu.row === row && e.button !== 2) { e.preventDefault(); return; }
    if (press) { clearTimeout(press.timer); press.fired = true; swipe = null; }   // the browser's own long-press came first
    const keyboard = e.button !== 2 && !e.clientX && !e.clientY;
    if (openRowMenu(row, keyboard ? null : e.clientX, keyboard ? null : e.clientY)) e.preventDefault();
  });
  listEl.addEventListener('keydown', e => {
    const row = e.target.closest?.('.wm-item');
    if (!row || !(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return;
    e.preventDefault();
    openRowMenu(row, null, null);
  });

  // Pull the list down from its top to refresh (touch).
  const pull = $('.wm-pull');
  const PULL_AT = 64;
  let pullY = null, pulled = 0;
  listEl.addEventListener('touchstart', e => { pullY = listEl.scrollTop <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null; pulled = 0; }, { passive: true });
  listEl.addEventListener('touchmove', e => {
    if (pullY === null || swipe && swipe.on) return;
    const d = e.touches[0].clientY - pullY;
    if (d <= 0 || listEl.scrollTop > 0) { pulled = 0; pull.style.height = ''; return; }
    pulled = Math.min(96, d * 0.5);
    pull.style.height = pulled + 'px';
    pull.classList.toggle('wm-armed', pulled >= PULL_AT);
    pull.style.setProperty('--turn', `${Math.round(pulled * 4)}deg`);
  }, { passive: true });
  listEl.addEventListener('touchend', () => {
    if (pullY === null) return;
    pullY = null;
    if (pulled >= PULL_AT) refresh(true);
    pulled = 0;
    pull.style.height = '';
    pull.classList.remove('wm-armed');
  });

  function refresh(touch) {
    const btns = document.querySelectorAll('[data-act="refresh"]');
    btns.forEach(b => b.setAttribute('aria-busy', 'true'));
    if (touch) pull.classList.add('wm-busy');
    return loadAccounts().then(ok => ok && load(true, { toNewest: true })).catch(err => say(err.message))
      .finally(() => { btns.forEach(b => b.removeAttribute('aria-busy')); pull.classList.remove('wm-busy'); });
  }

  // Phone search: the bottom bar turns into the search field; ✕ or Back closes it and shows all mail again.
  const bbar = $('.wm-bbar'), bsearch = $('.wm-bsearch');
  function find() {
    state.finding = true;
    syncTabs();
    bbar.classList.add('wm-finding');
    bsearch.hidden = false;
    bsearch.q.value = state.q;
    bsearch.q.focus();
  }
  function unfind() {
    state.finding = false;
    syncTabs();
    bbar.classList.remove('wm-finding');
    bsearch.hidden = true;
    bsearch.q.blur();
    $('.wm-search input').value = '';
    if (state.q) { state.q = ''; load(true); }
  }
  bsearch.addEventListener('submit', e => { e.preventDefault(); state.q = bsearch.q.value.trim(); $('.wm-search input').value = state.q; bsearch.q.blur(); load(true); });
  bsearch.q.addEventListener('search', () => { if (!bsearch.q.value && state.q) { state.q = ''; load(true); } });

  // ---------- wiring ----------
  document.addEventListener('click', e => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const name = act.dataset.act;
    if (name === 'write') compose();
    else if (name === 'add') connect();
    else if (name === 'settings') openSettings();
    else if (name === 'scope') scopeSheet();
    else if (name === 'refresh') refresh(false);
    else if (name === 'find') find();
    else if (name === 'unfind') unfind();
    else if (name === 'markall') markAll();
    else if (name === 'unread') toggleUnread();
  });
  // One app frame (wizard-ux issue 2544, Wizard's switch wizard/app-frame, off by default): on a phone Wizard draws Mail's
  // only header, so Search and Write sit there, in the same places as in every app (WizardApp.titlebar), and the bottom
  // bar keeps only the search field Search opens. Wizard says so through html[data-wz-frame]; html[data-frame-head]
  // once it shows them (styles.css). Off, or an older Wizard: the bottom bar stays as it is.
  const FRAME_TOOLS = [{ id: 'search', kind: 'button', icon: 'search', text: 'Search', label: 'Search mail' }, { id: 'write', kind: 'button', icon: 'compose', text: 'Write', label: 'Write' }];
  let frameKey = null, frameGen = 0;
  function syncFrame() {
    // Also while Wizard's bottom bar holds Mail's tabs on its own icon (wizard-ux issue 2648, html[data-wm-tabs] outside the
    // frame): Search and Write go to Wizard's header there too, so Mail's own bottom bar doesn't sit over Wizard's.
    const html = document.documentElement, tb = window.WizardApp?.titlebar, want = !!tb?.set && (html.hasAttribute('data-wz-frame') || html.hasAttribute('data-wm-tabs')) && phoneSize();
    const key = String(want); if (key === frameKey) return; frameKey = key;
    if (!tb?.set) { document.documentElement.removeAttribute('data-frame-head'); return; }
    const gen = ++frameGen;
    let pending; try { pending = Promise.resolve(tb.set(want ? FRAME_TOOLS : null, ({ id } = {}) => { if (id === 'search') find(); else if (id === 'write') compose(); })); } catch (_) { pending = Promise.resolve(false); }
    pending.then(ok => ok === true, () => false).then(ok => { if (gen === frameGen) document.documentElement.toggleAttribute('data-frame-head', want && ok); });
  }
  try { new MutationObserver(() => { syncFrame(); syncTabs(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-wz-frame', 'data-wm-tabs'] }); } catch (_) {}
  // Mail's shared navigation (issue 52) in Wizard's one app frame: on a phone Mail hands Wizard its Inbox, Sent and
  // Filter tabs (WizardApp.tabs), which Wizard draws in its one shared tab bar right
  // above the phone bar; Mail never draws or places that bar itself. While Wizard shows them, html[data-wm-tabs] hides
  // Mail's own folder and Unread chips (styles.css); Filter shows those same chips again (Drafts, Archive, Trash, Unread),
  // so no second filter system. The tabs step aside while a message, search or sheet is open, so they never cover it.
  let tabsKey = 'null', tabsGen = 0, filtersOpen = false;
  function tabList() {
    const inbox = state.folder === 'inbox' && !state.unread, sent = state.folder === 'sent';
    return [{ id: 'inbox', label: 'Inbox', on: inbox }, { id: 'sent', label: 'Sent', on: sent }, { id: 'filter', label: 'Filter', on: !inbox && !sent, menu: true }];
  }
  function onTab({ id } = {}) {
    if (id === 'inbox' || id === 'sent') { filtersOpen = false; root.classList.remove('wm-filters-open'); pickFolder(id, false); return; }
    if (id !== 'filter') return;
    filtersOpen = !filtersOpen;
    root.classList.toggle('wm-filters-open', filtersOpen);
  }
  function syncTabs() {
    const api = window.WizardApp?.tabs;
    // Opened from its own home-screen icon (wizard-ux issue 2648, Wizard's switch wizard/standalone-app-bottom-navigation, off
    // by default), Wizard puts these tabs in its bottom bar around the orb too. Wizard answers true only while it draws
    // them; otherwise (an older Wizard, a window in the main Wizard shell) the answer is false and nothing changes here.
    const want = !!api?.set && phoneSize() && mailAccounts().length > 0
      && state.view === 'list' && !state.finding && !document.querySelector('dialog[open], .wc-layer, .wm-viewer');
    const list = want ? tabList() : null;
    const key = JSON.stringify(list); if (key === tabsKey) return; tabsKey = key;
    if (!api?.set) { document.documentElement.removeAttribute('data-wm-tabs'); return; }
    const gen = ++tabsGen;
    let pending; try { pending = Promise.resolve(api.set(list, onTab)); } catch (_) { pending = Promise.resolve(false); }
    pending.then(ok => ok === true, () => false).then(ok => {
      if (gen !== tabsGen) return;
      const had = document.documentElement.hasAttribute('data-wm-tabs');
      document.documentElement.toggleAttribute('data-wm-tabs', !!list && ok);
      if (!list || !ok) { filtersOpen = false; root.classList.remove('wm-filters-open'); }
      // the list gained or lost room at its bottom for the bar: keep the newest mail in view on a phone
      if (had !== (!!list && ok) && phoneOrder && stick) listEl.scrollTop = listEl.scrollHeight;
    });
  }
  // Sheets, the composer and the photo viewer come and go as elements; the tabs follow them.
  try { new MutationObserver(() => syncTabs()).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] }); } catch (_) {}
  $('.wm-search').addEventListener('submit', e => { e.preventDefault(); state.q = e.target.q.value.trim(); bsearch.q.value = state.q; load(true); });
  $('.wm-search input').addEventListener('search', e => { if (!e.target.value && state.q) { state.q = ''; load(true); } });
  // New mail on return, at most every two minutes (each refresh costs Composio calls on Quick connect accounts).
  const maybeRefresh = () => { if (document.visibilityState === 'visible' && mailAccounts().length && Date.now() - state.lastLoad > 120_000 && !state.compose) load(true); };
  document.addEventListener('visibilitychange', maybeRefresh);
  addEventListener('focus', maybeRefresh);
  new ResizeObserver(() => {
    root.classList.toggle('wm-narrow', narrow());
    // crossing between phone and wide flips the list order
    if (phoneOrder !== null && phoneOrder !== phoneSize() && state.messages.length) renderList();
    if (!phoneSize() && state.finding) { state.finding = false; bbar.classList.remove('wm-finding'); bsearch.hidden = true; }
    syncFrame();
    syncTabs();
  }).observe(root);

  // ---------- badge and Wizard inbox links ----------
  // The badge counts the unread inbox mail the Wizard inbox feed lists (api/inbox, newest 50), so the icon and
  // Chats always show the same number. Items open here as #msg=<account>:<id>.
  // `more`: unread mail beyond the newest 50, so the badge reads "50+" instead of looking exact.
  let unreadKeys = new Set(), badgeAt = 0, unreadMore = false;
  async function refreshBadge(force) {
    if (!force && Date.now() - badgeAt < 60_000) return;
    badgeAt = Date.now();
    try {
      const r = await fetch('api/inbox', { credentials: 'same-origin', cache: 'no-store' });
      const v = r.ok ? await r.json() : null;
      if (!v || !Array.isArray(v.items)) return;
      unreadKeys = new Set(v.items.map(i => i.key)); unreadMore = v.more === true;
      if (window.WizardApp && WizardApp.badge) WizardApp.badge.set(v.items.length, { more: unreadMore });
      showCounts();
    } catch (_) {}
  }
  function readOne(m) { unreadLocal(m, false); }
  // Change the counted list at once (the next badge refresh confirms it from the server).
  function unreadLocal(m, unread) {
    const key = `msg:${m.account}:${m.id}`;
    const had = unreadKeys.has(key);
    if (unread && !had && state.folder === 'inbox') unreadKeys.add(key);
    else if (!unread && had) unreadKeys.delete(key);
    else return;
    if (window.WizardApp && WizardApp.badge) WizardApp.badge.set(unreadKeys.size, { more: unreadMore });
    showCounts();
  }
  // Links that open one place in Mail, each part encoded: #msg=<account>:<id> (Wizard's inbox), and from the agent's
  // tools (issue 93) #msg=<account>:<id>:<folder>, #folder=<folder>[:<account>] and #draft=<account>:<message id>[:<draft id>].
  let linkNo = 0;
  function openFromLink() {
    const hit = /^#(msg|folder|draft)=(.+)$/.exec(location.hash || '');
    if (!hit) return;
    try { history.replaceState(history.state, '', location.pathname + location.search); } catch (_) {}
    let parts;
    try { parts = hit[2].split(':').map(decodeURIComponent); } catch (_) { return; }
    const [first, second, third] = parts;
    const mine = ++linkNo;  // only the last tapped link opens something
    const known = id => FOLDERS.some(f => f[0] === id);
    if (hit[1] !== 'msg' || third) {
      // These also change the folder or open the Send screen: never over a mail he is still writing.
      if (unsent) { unsent.textContent = 'Save or close this mail first, then tap the link again.'; return; }
      closeSheet();
    }
    if (hit[1] === 'folder') { if (known(first)) showFolder(first, second); return; }
    if (!second) return;
    if (hit[1] === 'draft') { openDraftLink(first, second, third, () => mine === linkNo); return; }
    if (known(third)) showFolder(third, first);
    openMessage(state.messages.find(x => x.id === second && x.account === first) || { id: second, account: first, unread: true });
  }
  // A folder from a link, without a search, and never hidden by another account he was looking at.
  function showFolder(folder, account) {
    if (state.scope !== account) state.scope = 'all';
    if (state.view === 'reader') closeReader();
    state.q = $('.wm-search input').value = bsearch.q.value = '';
    pickFolder(folder, false);
  }
  async function openDraftLink(account, id, draftId, current) {
    showFolder('drafts', account);
    say('Opening your draft…');
    let v;
    try { v = await api('api/draft?' + new URLSearchParams({ account, id, ...(draftId ? { draft: draftId } : {}) })); }
    catch (e) { if (current()) say(e.message); return; }
    if (!current()) return;
    toast.classList.remove('on');
    if (unsent || state.folder !== 'drafts' || state.view !== 'list') return;  // he went on to something else meanwhile
    compose({ mode: 'draft', from: account, msg: v.message, still: true });
  }
  addEventListener('hashchange', () => { if (mailAccounts().length) openFromLink(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refreshBadge(); loadSwitches(); } });

  loadSwitches().then(() => loadAccounts()).then(ok => { if (!ok) return; load(true); openFromLink(); refreshBadge(true); }).catch(e => {
    listEl.replaceChildren(el('div', null, 'wz-empty'));
    listEl.firstChild.append(el('strong', 'Mail is not available'), el('p', e.message));
  });
})();
