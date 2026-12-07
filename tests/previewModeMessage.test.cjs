const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const context = { module: { exports: {} }, require() { return { HtmlPluginOpMode: { Unrestricted: "UnestrictedMode" } }; } };
vm.runInNewContext(transformSync(fs.readFileSync(require.resolve('../src/previewModeMessage.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code, context);
const { previewModeMessage } = context.module.exports;
test('interactive previews disclose enabled scripts and trust in both languages', () => {
  assert.match(previewModeMessage('UnestrictedMode', 'en'), /scripts are enabled.*trusted HTML/);
  assert.match(previewModeMessage('UnestrictedMode', 'zh-CN'), /允许网页脚本.*可信 HTML/);
});
test('all restricted modes explain inactive controls and how to restore interaction', () => {
  for (const mode of ['BalanceMode', 'TextMode', 'HighRestrictedMode', 'LowRestrictedMode']) {
    assert.match(previewModeMessage(mode, 'en'), /scripts are restricted.*Unrestricted.*reopen/);
    assert.match(previewModeMessage(mode, 'zh-TW'), /脚本受限.*Unrestricted.*重新打开/);
  }
});
