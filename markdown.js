/* Tiny safe Markdown renderer (no HTML passthrough). window.md(text) -> HTML string.
   Supports: # to ###### headings, **bold**, *italic*, ***both***, ~~strike~~, `code`, ``` code blocks,
   > quotes, - * + lists (nested), 1. lists, - [ ] task lists, --- rules, [links](url), bare URLs, tables. */
(() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function emphasis(s) {
    s = s.replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>');
    s = s.replace(/\*(?=[^\s*])([\s\S]*?[^\s*])\*/g, '<em>$1</em>');
    s = s.replace(/(^|[^\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    return s;
  }

  function inline(raw) {
    const hold = [];
    const keep = html => '\u0001' + (hold.push(html) - 1) + '\u0001';
    let s = String(raw ?? '');
    s = s.replace(/`([^`\n]+)`/g, (_, c) => keep('<code>' + esc(c) + '</code>'));
    s = esc(s);
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      (_, t, u) => keep('<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + emphasis(t) + '</a>'));
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, (m, pre, u) => {
      const tail = (u.match(/[.,;:!?)]+$/) || [''])[0];
      const url = tail ? u.slice(0, -tail.length) : u;
      return pre + keep('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>') + tail;
    });
    s = emphasis(s);
    return s.replace(/\u0001(\d+)\u0001/g, (_, i) => hold[+i]);
  }

  const LI = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
  function list(lines, i) {
    const first = lines[i].match(LI), base = first[1].length, tag = /\d/.test(first[2]) ? 'ol' : 'ul';
    let html = '<' + tag + '>';
    while (i < lines.length) {
      const m = lines[i].match(LI);
      if (!m || m[1].length < base) break;
      if (m[1].length > base) {
        const [sub, ni] = list(lines, i);
        html = html.endsWith('</li>') ? html.slice(0, -5) + sub + '</li>' : html + sub;
        i = ni; continue;
      }
      let text = m[3];
      const t = text.match(/^\[( |x|X)\]\s+(.*)$/);
      if (t) html += '<li class="task"><input type="checkbox" disabled' + (t[1] !== ' ' ? ' checked' : '') + '> ' + inline(t[2]) + '</li>';
      else html += '<li>' + inline(text) + '</li>';
      i++;
    }
    return [html + '</' + tag + '>', i];
  }

  const cells = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  const isSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-');
  const startsBlock = l => /^```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*>/.test(l) || LI.test(l) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(l);

  function md(src) {
    const lines = String(src ?? '').replace(/\r/g, '').split('\n');
    const out = []; let i = 0;
    while (i < lines.length) {
      const ln = lines[i];
      if (/^```/.test(ln)) {
        const buf = []; i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        i++; out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>'); continue;
      }
      if (/^\s*$/.test(ln)) { i++; continue; }
      let m = ln.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (m) { out.push('<h' + m[1].length + '>' + inline(m[2]) + '</h' + m[1].length + '>'); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) { out.push('<hr>'); i++; continue; }
      if (/^\s*>/.test(ln)) {
        const buf = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push('<blockquote>' + md(buf.join('\n')) + '</blockquote>'); continue;
      }
      if (LI.test(ln)) { const [h, ni] = list(lines, i); out.push(h); i = ni; continue; }
      if (ln.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
        const head = cells(ln), al = cells(lines[i + 1]).map(c => c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : '');
        i += 2; const rows = [];
        while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        const td = (t, c, k) => '<' + t + (al[k] ? ' style="text-align:' + al[k] + '"' : '') + '>' + inline(c) + '</' + t + '>';
        out.push('<div class="tablewrap"><table><thead><tr>' + head.map((c, k) => td('th', c, k)).join('') + '</tr></thead><tbody>' +
          rows.map(r => '<tr>' + head.map((_, k) => td('td', r[k] || '', k)).join('') + '</tr>').join('') + '</tbody></table></div>');
        continue;
      }
      const buf = [];
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !(buf.length && startsBlock(lines[i]))) buf.push(lines[i++]);
      out.push('<p>' + buf.map(inline).join('<br>') + '</p>');
    }
    return out.join('');
  }
  if (typeof window !== "undefined") window.md = md;
  if (typeof module !== 'undefined') module.exports = md;
})();
