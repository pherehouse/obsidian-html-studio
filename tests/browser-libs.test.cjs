const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Community review does not rely on the ambient Node typings that can make a
// missing ES library declaration appear valid during ordinary local builds.
test('browser helpers and form parsing compile without ambient Node libraries', () => {
  const root = path.join(__dirname, '..');
  const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const options = { ...parsed.options, types: [], noEmit: true, skipLibCheck: true };
  const text = fs.readFileSync(path.join(root, 'src/HtmlView.ts'), 'utf8');
  const source = ts.createSourceFile('HtmlView.ts', text, ts.ScriptTarget.Latest, true);
  const declarations = source.statements.filter(node =>
    ['FormEntry', 'FormState', 'parseFormState'].includes(node.name?.text));
  assert.equal(declarations.length, 3);
  const probe = path.join(root, '__browser_type_probe__.ts');
  const probeText = declarations.map(node => node.getText(source)).join('\n');
  const host = ts.createCompilerHost(options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (file, version, ...rest) => file === probe
    ? ts.createSourceFile(file, probeText, version, true)
    : originalGetSourceFile(file, version, ...rest);
  const program = ts.createProgram([
    path.join(root, 'src/anchorNavigation.ts'),
    path.join(root, 'src/frameNavigation.ts'),
    probe,
  ], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: f => f, getCurrentDirectory: () => root, getNewLine: () => '\n',
  }));
});
