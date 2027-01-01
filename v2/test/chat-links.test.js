import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import headless from '@xterm/headless';
import { chatLinks, linkedText, terminalLinks, trackHoveredLink } from '../web/js/chat-links.js';

test('全文檢視保留原文，支援 Markdown 內網址、中文標點和本機服務', () => {
  const text = '看[文件](https://example.org/a_(b)?a=1&b=2#c)，或 http://localhost:3000/。\n<em>原文</em>';
  const parts = linkedText(text, href => ({ href }));
  assert.deepEqual(parts.filter(p => p.href), [{ href: 'https://example.org/a_(b)?a=1&b=2#c' }, { href: 'http://localhost:3000/' }]);
  assert.equal(parts.map(p => p.href || p).join(''), text);
});

test('略過非網頁協定和缺少主機的網址', () => {
  assert.deepEqual(chatLinks('javascript:alert(1) file:///tmp/x data:text/plain,x https://?a'), []);
});

test('終端的連結位置依照寬字、組合字與自動折行，換行後不串接', async t => {
  const term = new headless.Terminal({ cols: 16, rows: 6, allowProposedApi: true });
  t.after(() => term.dispose());
  const url = 'https://example.org/abc';
  await new Promise(resolve => term.write('中文e\u0301 ' + url + '\r\nnext', resolve));
  let opened;
  const provider = terminalLinks(term, (_, uri) => { opened = uri; });
  for (const row of [1, 2, 3]) {
    const links = await new Promise(resolve => provider.provideLinks(row, resolve));
    if (row === 3) { assert.deepEqual(links, []); continue; }
    assert.equal(links.length, 1);
    assert.deepEqual(links[0].range, { start: { x: 7, y: 1 }, end: { x: 13, y: 2 } });
    links[0].activate({}, links[0].text);
    assert.equal(opened, url);
  }
});

test('接線：選取文字與點連結不互相干擾，全文兩種角色和核對表都使用安全連結', () => {
  const tabs = readFileSync(new URL('../web/js/tabs.js', import.meta.url), 'utf8');
  assert.match(tabs, /term\.registerLinkProvider\(terminalLinks\(term,/);
  assert.match(tabs, /event\.button === 0 && !term\.hasSelection\(\)\) openWebLink\(url\)/);
  assert.match(tabs, /scr\.classList\.contains\('xterm-cursor-pointer'\)\) return/);
  const transcript = readFileSync(new URL('../web/js/ui/transcript.js', import.meta.url), 'utf8');
  assert.ok(transcript.includes("h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, href)"));
  assert.ok(transcript.includes("m.role === 'user' ? linkText(m.text) : withVerdicts(m.text)"));
  assert.match(transcript, /h\('span.vrow'.*linkText\(ln\)/);
});

test('終端連結回報游標底下的網址，離開後清空', async t => {
  const term = new headless.Terminal({ cols: 40, rows: 3, allowProposedApi: true });
  t.after(() => term.dispose());
  await new Promise(resolve => term.write('https://example.org/abc', resolve));
  const hovered = trackHoveredLink();
  const [link] = await new Promise(resolve => terminalLinks(term, () => {}, hovered).provideLinks(1, resolve));
  assert.equal(hovered.current(), null);
  link.hover({}, link.text);
  assert.equal(hovered.current(), 'https://example.org/abc');
  link.leave({}, link.text);
  assert.equal(hovered.current(), null);
});
