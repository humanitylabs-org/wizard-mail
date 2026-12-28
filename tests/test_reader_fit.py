"""#80: a newsletter wider than the phone was cut off at the right edge. Runs the reader's own frame code (web/app.js
htmlFrame, web/readerfit.js) on sanitized made-up newsletters in headless Chrome and measures what is lost at the sides."""
import base64
import glob
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / 'app'), str(ROOT / 'tests')]
import newsletters  # noqa: E402
import sanitize  # noqa: E402

WIDTHS = [288, 361, 380]  # the frame's width on a 320, 393 and 412 px phone
PICTURE = 'data:image/svg+xml;base64,' + base64.b64encode(
    b'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="400"><rect width="1600" height="400" fill="green"/></svg>').decode()
PAGE = r"""<!doctype html><meta charset="utf-8"><style>.wm-frame{display:block;width:100%;border:0}.wm-original{overflow-x:auto}</style>
<div id="room"></div><script src="readerfit.js"></script><script>
const el = (tag, text, cls, attrs) => { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls;
  for (const k in attrs || {}) n.setAttribute(k, attrs[k]); return n; };
const button = (text, fn, cls) => { const b = el('button', text, cls); b.onclick = fn; return b; };
const fillCids = () => {};
let frameObserver = null;
CODE
const wait = ms => new Promise(r => setTimeout(r, ms));
function look() {
  const box = document.querySelector('.wm-framebox'), frame = box.firstChild, doc = frame.contentDocument, width = doc.documentElement.clientWidth;
  const lost = [], sizes = [], walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let bottom = 0;
  while (walk.nextNode()) {
    const node = walk.currentNode;
    if (!node.data.trim() || node.parentElement.tagName === 'STYLE' || node.data.includes('SECRETPREHEADER')) continue;
    let left = 0, right = width, low = Infinity;
    for (let p = node.parentElement; p !== doc.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') {
      const r = p.getBoundingClientRect(); left = Math.max(left, r.left); right = Math.min(right, r.right); low = Math.min(low, r.bottom);
    }
    const range = doc.createRange(); range.selectNodeContents(node);
    sizes.push(parseFloat(getComputedStyle(node.parentElement).fontSize));
    for (const r of range.getClientRects()) {
      bottom = Math.max(bottom, r.bottom);
      if (r.left < left - 1 || r.right > right + 1 || r.top >= low) { lost.push(node.data.trim().slice(0, 40)); break; }
    }
  }
  for (const img of doc.images) if (img.getBoundingClientRect().right > width + 1) lost.push('picture');
  const secret = [...doc.querySelectorAll('div')].some(d => d.textContent.startsWith('SECRETPREHEADER') && d.offsetHeight > 2 && getComputedStyle(d).visibility === 'visible');
  const note = document.querySelector('.wm-fitnote');
  return { lost, secret, small: Math.min(...sizes), sideways: doc.documentElement.scrollWidth > width + 1, cut: bottom > frame.offsetHeight + 1,
    note: note.hidden ? '' : note.textContent, links: [...doc.links].map(a => a.href), pictures: doc.images.length, touched: !!doc.querySelector('[style*="min-width: 0px !important"],[style*="all: revert"]'),
    box: [box.clientWidth, box.scrollWidth], text: doc.body.innerText };
}
(async () => {
  const mails = await (await fetch('mails.json')).json(), out = {}, room = document.getElementById('room');
  for (const name in mails) {
    room.style.width = '288px';
    room.replaceChildren(htmlFrame(mails[name], false, null));
    await new Promise(r => room.querySelector('iframe').addEventListener('load', r));
    await wait(60);
    out[name] = {};
    for (const width of [288, 361, 380, 640, 288]) { room.style.width = width + 'px'; await wait(60); out[name][width] = look(); }
    if (!room.querySelector('.wm-fitnote').hidden) {
      room.querySelector('.wm-fitnote button').click(); await wait(60); out[name].original = look();
      room.querySelector('.wm-fitnote button').click(); await wait(60); out[name].back = look();
    }
  }
  return out;
})().catch(e => ({ failed: String(e.stack) })).then(out => fetch('done', { method: 'POST', body: JSON.stringify(out) }));
</script>"""


def chrome():
    for name in ('google-chrome', 'chromium', 'chromium-browser'):
        if shutil.which(name):
            return shutil.which(name)
    found = glob.glob(os.path.expanduser('~/.cache/ms-playwright/chromium_headless_shell-*/*/*headless-shell*'))
    return next((f for f in found if os.access(f, os.X_OK) and os.path.isfile(f)), None)


class Page(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        self.server.results.put(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.send_response(204)
        self.end_headers()


class ReaderFitTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        browser = chrome()
        if not browser:
            if os.environ.get('CI'):
                raise AssertionError('CI has no Chrome: the reader fit would go untested')
            raise unittest.SkipTest('Chrome is not installed')
        js = (ROOT / 'web/app.js').read_text()
        code = js[js.index('  function htmlFrame('):js.index('  // ---------- changes')]
        mails = {name: sanitize.clean(raw)[0] for name, raw in newsletters.ALL.items()}
        mails['fixed, pictures shown'] = sanitize.clean(newsletters.ALL['fixed'].replace(newsletters.PIC, PICTURE), images=True)[0]
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            Path(tmp, 'page.html').write_text(PAGE.replace('CODE', code))
            Path(tmp, 'mails.json').write_text(json.dumps(mails))
            shutil.copy(ROOT / 'web/readerfit.js', tmp)
            srv = ThreadingHTTPServer(('127.0.0.1', 0), partial(Page, directory=tmp))
            srv.results = queue.Queue()
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            run = subprocess.Popen([browser, '--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', f'--user-data-dir={tmp}/profile',
                                    f'http://127.0.0.1:{srv.server_address[1]}/page.html'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                cls.seen = srv.results.get(timeout=90)
            finally:
                run.terminate()
                run.wait()
                srv.shutdown()
                srv.server_close()
        if 'failed' in cls.seen:
            raise AssertionError(cls.seen['failed'])

    def test_nothing_is_lost_at_any_width(self):
        for name, widths in self.seen.items():
            for width in [*map(str, WIDTHS), '640']:
                with self.subTest(mail=name, width=width):
                    got = widths[width]
                    self.assertEqual(got['lost'], [])
                    self.assertFalse(got['sideways'], 'the message slides sideways')
                    self.assertFalse(got['cut'], 'the message ends below its frame')
                    self.assertFalse(got['secret'], 'hidden preview text came back')
                    self.assertGreaterEqual(got['small'], 12.75, 'text was made smaller')  # a hidden picture's name is .85em

    def test_only_a_mail_that_is_too_wide_is_touched(self):
        self.assertFalse(self.seen['normal']['288']['touched'])
        self.assertTrue(self.seen['fixed']['288']['touched'])

    def test_changed_design_offers_the_original(self):
        self.assertEqual({name for name, widths in self.seen.items() if widths['288']['note']}, {'columns', 'pinned'})
        for name in ('columns', 'pinned'):
            original, back = self.seen[name]['original'], self.seen[name]['back']
            self.assertFalse(original['touched'])
            self.assertEqual(original['lost'], [])
            self.assertGreater(original['box'][1], original['box'][0], 'the original scrolls in its own box')
            self.assertIn('Fit to screen', original['note'])
            self.assertEqual(back, self.seen[name]['288'])

    def test_links_and_pictures_stay(self):
        self.assertIn('https://news.example/pinned', self.seen['pinned']['288']['links'])
        self.assertEqual(self.seen['pinned']['288']['text'].count('EDGE'), 1)
        self.assertEqual(self.seen['fixed, pictures shown']['288']['pictures'], 1)
        self.assertEqual(self.seen['fixed']['288']['pictures'], 0)


if __name__ == '__main__':
    unittest.main()
