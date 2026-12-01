const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const observerContext = { module: { exports: {} } };
vm.runInNewContext(transformSync(fs.readFileSync(require.resolve('../src/frameNavigation.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code, observerContext);

const files = { 'demo.html': { path: 'demo.html' }, 'other.html': { path: 'other.html' } };
class FileView {
  constructor(leaf) { this.leaf = leaf; this.file = files['demo.html']; }
  getState() { return { file: this.file?.path }; }
  async setState(state) { this.file = files[state.file]; }
}
const code = transformSync(fs.readFileSync(require.resolve('../src/HtmlView.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs', target: 'es2020',
}).code;
const context = {
  module: { exports: {} },
  require(name) {
    if (name === 'obsidian') return { FileView };
    if (name === './HtmlPluginSettings') return { isMacPlatform: () => false, isIosPlatform: () => false };
    if (name === './frameNavigation') return observerContext.module.exports;
    return {};
  },
};
vm.runInNewContext(code, context);
const { HtmlView, parseFormState } = context.module.exports;

function fixture(initialHash = '') {
  const calls = [];
  const listeners = new Map();
  const iframe = { contentWindow: {
    location: { hash: initialHash, href: `about:srcdoc${initialHash}` },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    history: {
      pushState(state, title, url) {
        assert.ok(url.startsWith('about:srcdoc#'), 'fragment must resolve against srcdoc, not resource base');
        iframe.contentWindow.location.hash = url.slice(url.indexOf('#'));
      },
      replaceState(state, title, url) {
        assert.ok(url.startsWith('about:srcdoc#'), 'fragment must resolve against srcdoc, not resource base');
        iframe.contentWindow.location.hash = url.slice(url.indexOf('#'));
      },
    },
  } };
  const leaf = {
    getViewState: () => ({ type: 'html-view', state: view.getState() }),
    async setViewState(state) {
      const before = view.getState();
      const result = { history: false };
      await view.setState(state.state, result);
      calls.push({ before, state: state.state, history: result.history });
    },
  };
  const view = new HtmlView(leaf, {});
  view.mainView = { iframe };
  view.setupNavigationHistory(iframe);
  return { view, iframe, calls, change: () => listeners.get('hashchange')() };
}

test('native leaf history receives the previous route before committing the new route', async () => {
  const { view, iframe, calls, change } = fixture('#new');
  iframe.contentWindow.location.hash = '#artifacts';
  assert.equal(view.getState().htmlStudioHash, '#new');
  change();
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].before.htmlStudioHash, '#new');
  assert.equal(calls[0].state.htmlStudioHash, '#artifacts');
  assert.equal(calls[0].history, true);
  assert.equal(view.getState().htmlStudioHash, '#artifacts');
  assert.equal(view.file.path, 'demo.html');
});

test('back/forward restores the iframe route without recording a second entry', async () => {
  const { view, iframe, calls, change } = fixture('#artifacts');
  for (const hash of ['#new', '#artifacts', '#chat/g1', '']) {
    await view.setState({ file: 'demo.html', htmlStudioHash: hash }, { history: false });
    assert.equal(iframe.contentWindow.location.hash, hash);
    change();
    await new Promise(setImmediate);
    assert.equal(calls.length, 0);
  }
});

test('restored routes wait until the iframe is loaded', async () => {
  const { view, iframe, change, calls } = fixture();
  view.navigationReady = false;
  await view.setState({ file: 'demo.html', htmlStudioHash: '#artifacts' }, { history: false });
  assert.equal(iframe.contentWindow.location.hash, '');
  view.setupNavigationHistory(iframe);
  assert.equal(iframe.contentWindow.location.hash, '#artifacts');
  change();
  await new Promise(setImmediate);
  assert.equal(calls.length, 0);
});

test('pages can choose an initial hash without adding an extra history entry', () => {
  const { view, calls } = fixture('#home');
  assert.equal(view.getState().htmlStudioHash, '#home');
  assert.equal(calls.length, 0);
});

test('events from an old iframe do not change a newly opened document', async () => {
  const { view, iframe, calls, change } = fixture();
  view.mainView.iframe = {};
  iframe.contentWindow.location.hash = '#old';
  change();
  await new Promise(setImmediate);
  assert.equal(calls.length, 0);
});

test('scripted pushState routes are recorded in order without changing the live route', async () => {
  const { view, iframe, calls } = fixture();
  iframe.contentWindow.history.pushState(null, '', '#new');
  iframe.contentWindow.history.pushState(null, '', '#artifacts');
  await view.navigationUpdate;
  assert.equal(calls.length, 2);
  assert.equal(calls[0].before.htmlStudioHash, '');
  assert.equal(calls[1].before.htmlStudioHash, '#new');
  assert.equal(iframe.contentWindow.location.hash, '#artifacts');
});

test('replaceState changes the current entry without adding a back step', async () => {
  const { view, iframe, calls } = fixture('#new/f1');
  iframe.contentWindow.history.replaceState(null, '', '#new');
  await view.navigationUpdate;
  assert.equal(calls.length, 0);
  assert.equal(view.getState().htmlStudioHash, '#new');
});

test('navigation observer restores the original history methods when disposed', () => {
  const { view, iframe } = fixture();
  const wrapped = iframe.contentWindow.history.pushState;
  view.disposeNavigation();
  assert.notEqual(iframe.contentWindow.history.pushState, wrapped);
  assert.doesNotThrow(() => iframe.contentWindow.history.pushState(null, '', 'about:srcdoc#new'));
});


test('restored form values are validated before reaching DOM controls', () => {
  const parsed = parseFormState(JSON.stringify({
    text: { v: 'saved draft' }, checkbox: { c: false }, select: { m: ['a', 'b'] },
    badText: { v: { nested: 'invalid' } }, badSelect: { m: ['a', 7] }, nullValue: null,
  }));
  assert.equal(parsed.text.v, 'saved draft');
  assert.equal(parsed.checkbox.c, false);
  assert.equal(parsed.select.m.join(','), 'a,b');
  assert.equal(Object.keys(parsed).length, 3);
  for (const text of ['null', '[]', '42', '"text"']) assert.equal(Object.keys(parseFormState(text)).length, 0);
});
