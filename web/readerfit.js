/* Wizard Mail: makes a mail that is wider than the reader fit it (#80). Newsletters are often built for a 600 px page:
 * fixed-width tables, one-line text, wide pictures. Mail measures what would be lost at the sides and only then changes
 * the layout, in steps, stopping at the first one that shows everything:
 *   'asis'     nothing is lost, nothing is touched
 *   'reflow'   fixed widths, one-line rules and wide gaps go; text wraps at the size the sender gave it
 *   'stacked'  rows of columns that are still too wide wrap onto the next line
 *   'simple'   the sender's design goes; text, links and pictures stay
 * Text is never shrunk. Changes are inline styles only (they beat the mail's own !important), and undo() puts every
 * style attribute back, so a turned phone starts from the mail as it was sent. */
(() => {
  'use strict';
  const saved = new WeakMap();   // document -> Map(element -> its own style attribute)

  function set(el, styles) {
    const kept = saved.get(el.ownerDocument);
    if (!kept.has(el)) kept.set(el, el.getAttribute('style'));
    for (const name in styles) el.style.setProperty(name, styles[name], 'important');
  }
  function undo(doc) {
    for (const [el, style] of saved.get(doc) || []) {
      if (style === null) el.removeAttribute('style'); else el.setAttribute('style', style);
    }
    saved.set(doc, new Map());
  }

  const css = el => el.ownerDocument.defaultView.getComputedStyle(el);
  // Text the sender hid on purpose (inbox preview lines): not content, never brought back.
  function hidden(el, cs) {
    return cs.display === 'none' || cs.opacity === '0' ||
      (cs.display !== 'inline' && cs.overflowX !== 'visible' && (el.clientWidth <= 1 || el.clientHeight <= 1));
  }
  // The body, then every element and text in it that can be seen.
  function seen(doc) {
    const styles = new Map([[doc.body, css(doc.body)]]), texts = [];
    const walk = doc.createTreeWalker(doc.body, 5 /* elements and text */, node => {
      if (node.nodeType === 3) return node.data.trim() ? 1 : 3;
      if (node.tagName === 'STYLE') return 2;
      const cs = css(node);
      if (hidden(node, cs)) return 2;
      styles.set(node, cs);
      return 1;
    });
    while (walk.nextNode()) {
      const node = walk.currentNode;
      if (node.nodeType !== 3) continue;
      const cs = styles.get(node.parentElement);
      if (cs.visibility !== 'hidden' && parseFloat(cs.fontSize) > 1) texts.push(node);
    }
    return { styles, texts };
  }

  // True when a line of text or a picture sticks out of the page, or out of a box that cuts it off or scrolls sideways.
  function loses(doc) {
    const { styles, texts } = seen(doc), edges = new Map([[doc.body, [0, doc.documentElement.clientWidth]]]);
    for (const [el, cs] of styles) {
      if (el === doc.body) continue;
      const around = edges.get(el.parentElement);
      if (cs.overflowX === 'visible' || cs.display === 'inline') { edges.set(el, around); continue; }
      const r = el.getBoundingClientRect();
      edges.set(el, [Math.max(around[0], r.left), Math.min(around[1], r.right)]);
    }
    const out = (r, [left, right]) => r.width > 1 && r.right > -1500 && (r.left < left - 1 || r.right > right + 1);
    for (const el of styles.keys()) if (el.tagName === 'IMG' && out(el.getBoundingClientRect(), edges.get(el.parentElement))) return true;
    const range = doc.createRange();
    for (const text of texts) {
      range.selectNodeContents(text);
      for (const r of range.getClientRects()) if (out(r, edges.get(text.parentElement))) return true;
    }
    return false;
  }

  // Returns the cells that hold a word too long for a line; such a word may break anywhere.
  function reflow(doc) {
    const { styles, texts } = seen(doc);
    const own = styles.get(doc.body);
    const room = doc.documentElement.clientWidth - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight);
    const todo = new Map(), longCells = new Set();
    for (const [el, cs] of styles) {
      if (el.tagName === 'IMG') {
        // Next to a column of text a picture would shrink to nothing: it keeps up to a third of the line.
        const row = el.closest('tr'), least = row && row.cells.length > 1 ? Math.min(el.offsetWidth, room * 0.3) : 0;
        todo.set(el, { 'max-width': '100%', 'min-width': least + 'px', height: 'auto' });
        continue;
      }
      const s = { 'min-width': '0' };
      if (/^(nowrap|pre)$/.test(cs.whiteSpace)) s['white-space'] = cs.whiteSpace === 'pre' ? 'pre-wrap' : 'normal';
      if (cs.display !== 'inline' && el.getBoundingClientRect().width > room / 2) {
        s.width = cs.display === 'table' ? '100%' : 'auto';
        s['max-width'] = '100%';
        s['box-sizing'] = 'border-box';
        if (cs.display.endsWith('grid')) s.display = 'block';
      }
      if (cs.transform !== 'none') s.transform = 'none';
      if (cs.display.endsWith('flex')) s['flex-wrap'] = 'wrap';
      if (el !== doc.body) {
        const left = parseFloat(cs.marginLeft), right = parseFloat(cs.marginRight);
        const centred = left > 24 && Math.abs(left - right) <= 1;
        for (const [side, gap] of [['left', left], ['right', right]]) {
          if (centred) s['margin-' + side] = 'auto';
          else if (gap > 24) s['margin-' + side] = '12px';
          else if (gap < 0) s['margin-' + side] = '0';
          if (parseFloat(cs.getPropertyValue('padding-' + side)) > 24) s['padding-' + side] = '12px';
        }
      }
      if (el.tagName === 'BLOCKQUOTE') Object.assign(s, { margin: '0', 'padding-left': '6px', 'padding-right': '0' });   // long reply chains
      todo.set(el, s);
    }
    for (const text of texts) {
      const el = text.parentElement, longest = Math.max(...text.data.trim().split(/\s+/).map(word => word.length));
      if (longest * parseFloat(styles.get(el).fontSize) * 0.55 < room * 0.6) continue;
      todo.get(el)['overflow-wrap'] = 'anywhere';
      const cell = el.closest('td,th');
      if (cell) longCells.add(cell);
    }
    for (const [el, s] of todo) set(el, s);
    // Text that now takes more lines must not be cut off by a height meant for one.
    const low = [...styles].filter(([el, cs]) => el.tagName !== 'IMG' && cs.display !== 'inline' && el.scrollHeight > el.clientHeight + 1);
    for (const [el] of low) set(el, { height: 'auto', 'max-height': 'none' });
    return longCells;
  }

  // True when a sentence is left with a column of a few letters: nothing is lost, but nobody can read it.
  function unreadable(doc) {
    const { styles, texts } = seen(doc);
    return texts.some(text => {
      if (text.data.trim().length < 30) return false;
      let el = text.parentElement;
      while (el !== doc.body && styles.get(el).display === 'inline') el = el.parentElement;
      return el.clientWidth < 6 * parseFloat(styles.get(text.parentElement).fontSize);
    });
  }
  const squeezed = cell => cell.clientWidth < 6 * parseFloat(css(cell).fontSize);
  function stack(doc, longCells) {
    const wide = doc.documentElement.clientWidth;
    const tables = [...seen(doc).styles.keys()].filter(el => el.tagName === 'TABLE').reverse();   // innermost first
    for (const table of tables) {
      const r = table.getBoundingClientRect();
      if (r.right <= wide + 1 && r.left >= -1 && ![...longCells].some(cell => cell.closest('table') === table && squeezed(cell))) continue;
      set(table, { display: 'block' });
      for (const part of table.children) if (css(part).display !== 'none') set(part, { display: 'block' });
      for (const row of table.rows) {
        if (css(row).display === 'none') continue;
        set(row, { display: 'block' });
        const cells = [...row.cells].filter(cell => css(cell).display !== 'none');
        for (const cell of cells) set(cell, { display: cells.length > 1 ? 'inline-block' : 'block', width: 'auto', 'max-width': '100%', 'vertical-align': 'top' });
      }
    }
  }

  function simple(doc) {
    const { styles, texts } = seen(doc), shown = new Set();
    for (const text of texts) for (let el = text.parentElement; el && !shown.has(el); el = el.parentElement) shown.add(el);
    const todo = [...styles.keys()].map(el => {
      // Text hidden by its size or visibility would come back with the plain style.
      if (el !== doc.body && !shown.has(el) && el.textContent.trim() && !el.querySelector('img')) return [el, { display: 'none' }];
      const s = { all: 'revert', 'max-width': '100%' };
      if (el === doc.body) {
        Object.assign(s, { margin: '0', padding: '18px 20px', background: 'Canvas', color: 'CanvasText',
          font: '0.9375rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif', 'overflow-wrap': 'anywhere' });
      } else if (el.tagName === 'IMG') {
        s.height = 'auto';
        if (el.offsetWidth) s.width = el.offsetWidth + 'px';
      } else if (/^(TABLE|THEAD|TBODY|TFOOT|TR|CAPTION)$/.test(el.tagName)) s.display = 'block';
      else if (/^T[DH]$/.test(el.tagName)) Object.assign(s, { display: 'inline-block', 'margin-right': '.6em', 'vertical-align': 'top' });
      else if (el.tagName === 'PRE') s['white-space'] = 'pre-wrap';
      else if (/^(BLOCKQUOTE|DD|FIGURE)$/.test(el.tagName)) s.margin = '0 0 0 6px';
      else if (/^[UO]L$/.test(el.tagName)) s['padding-left'] = '20px';
      return [el, s];
    });
    for (const [el, s] of todo) set(el, s);
  }

  // Blocks pinned to a place on the sender's page run over each other when their widths go, so those are never reflowed.
  function pinned(doc) {
    return [...seen(doc).styles].some(([el, cs]) => /^(absolute|fixed)$/.test(cs.position) && el.textContent.trim() &&
      el.getBoundingClientRect().width > doc.documentElement.clientWidth / 3);
  }

  function fit(doc) {
    undo(doc);
    const root = doc.documentElement, tooWide = () => root.scrollWidth > root.clientWidth + 1;
    if (!tooWide() && !loses(doc)) return 'asis';
    let how = 'simple';
    if (!pinned(doc)) {
      const longCells = reflow(doc);
      how = 'reflow';
      if (tooWide() || loses(doc) || unreadable(doc) || [...longCells].some(squeezed)) { stack(doc, longCells); how = 'stacked'; }
      if (loses(doc) || unreadable(doc)) { undo(doc); how = 'simple'; }
    }
    if (how === 'simple') simple(doc);
    // Only an empty box can still stick out: no reason to let the page slide sideways.
    if (tooWide() && !loses(doc)) set(root, { 'overflow-x': 'hidden' });
    return how;
  }

  window.WizardMailFit = { fit, undo };
})();
