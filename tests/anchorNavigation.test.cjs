const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const { buildSync } = require('esbuild');

const { outputFiles } = buildSync({
  entryPoints: [path.join(__dirname, '../src/anchorNavigation.ts')],
  bundle: true, platform: 'node', format: 'cjs', write: false,
});
const context = { module: { exports: {} } };
vm.runInNewContext(outputFiles[0].text, context);
const { handleInternalAnchorClick } = context.module.exports;

function click(href, root = { nodeType: 9, location: { hash: '' }, getElementById: () => null }, prevented = false) {
  const anchor = {
    nodeName: 'A', getAttribute: () => href, getRootNode: () => root,
    href: href ? `https://example.com/prototype.html${href}` : '',
    hash: href?.trimStart().startsWith('#') ? href.trimStart() : '',
    outerHTML: `<a href="${href ?? ''}">Tab</a>`,
  };
  const event = {
    defaultPrevented: prevented,
    // Include nested SVG content: clicks need not target the anchor itself.
    composedPath: () => [{ nodeName: 'use' }, { nodeName: 'svg' }, anchor],
    preventDefault() { this.defaultPrevented = true; },
  };
  handleInternalAnchorClick(event);
  return { event, root };
}

test('hash routes work without a matching element ID', () => {
  const { event, root } = click('#artifacts');
  assert.equal(root.location.hash, '#artifacts');
  assert.equal(event.defaultPrevented, true);
});

test('nested hash routes and encoded fragments stay intact', () => {
  for (const href of ['#chat/g1', '#new/f4', '#%E4%B8%AD%E6%96%87', '#bad%ZZ', '#', '  #tab2']) {
    assert.equal(click(href).root.location.hash, href.trimStart());
  }
});

test('consecutive internal links are all handled', () => {
  const root = { nodeType: 9, location: { hash: '' }, getElementById: () => null };
  for (const href of ['#one', '#two', '#one']) {
    click(href, root);
    assert.equal(root.location.hash, href);
  }
});

test('page-owned click handlers keep control of navigation', () => {
  const root = { nodeType: 9, location: { hash: '' }, getElementById: () => ({}) };
  click('#tab', root, true);
  assert.equal(root.location.hash, '');
});

test('external, relative, and script links are untouched', () => {
  for (const href of ['https://example.com/#tab', 'other.html#tab', 'javascript:void(0)', '', null]) {
    const { event, root } = click(href);
    assert.equal(event.defaultPrevented, false);
    assert.equal(root.location.hash, '');
  }
});

test('non-anchor clicks are untouched', () => {
  handleInternalAnchorClick({
    defaultPrevented: false,
    composedPath: () => [{ nodeName: 'BUTTON' }],
    preventDefault: () => assert.fail('button click was intercepted'),
  });
});

test('shadow-root anchors scroll to decoded IDs', () => {
  let scrolled = false;
  const root = {
    nodeType: 11,
    getElementById(id) {
      assert.equal(id, '中文');
      return { scrollIntoView() { scrolled = true; } };
    },
  };
  assert.equal(click('#%E4%B8%AD%E6%96%87', root).event.defaultPrevented, true);
  assert.equal(scrolled, true);
});

test('malformed shadow-root fragments do not throw', () => {
  const root = { nodeType: 11, getElementById: () => null };
  assert.doesNotThrow(() => click('#bad%ZZ', root));
});
