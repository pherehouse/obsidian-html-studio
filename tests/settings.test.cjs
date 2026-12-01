const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const context = { module: { exports: {} }, require(name) {
  if (name === 'obsidian') return { PluginSettingTab: class {}, Platform: {} };
  return { HtmlPluginOpMode: { Balance: 'BalanceMode' }, OP_MODE_INFO_DATA: {}, OP_MODE_INFO_HTML: '' };
} };
vm.runInNewContext(transformSync(fs.readFileSync(require.resolve('../src/HtmlPluginSettings.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code, context);
test('every editable setting has a unique searchable definition', () => {
  const { HtmlSettingTab, DEFAULT_SETTINGS } = context.module.exports;
  const tab = new HtmlSettingTab({}, { settings: DEFAULT_SETTINGS });
  const definitions = tab.getSettingDefinitions();
  const keys = definitions.filter(d => d.control).map(d => d.control.key).sort();
  assert.equal(keys.join(','), Object.keys(DEFAULT_SETTINGS).filter(k => k !== 'zoomValue').sort().join(','));
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(definitions.every(d => typeof d.name === 'string' && d.name.length > 0));
  assert.equal(typeof tab.display, 'function', 'legacy renderer remains available');
});
