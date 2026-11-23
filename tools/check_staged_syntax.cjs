// Parse the contents supplied on stdin. Never read a source file from the worktree.
const ts = require(process.argv[2]);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const errors = [];
  for (const { name, text } of JSON.parse(input)) {
    let diagnostics;
    if (name.endsWith('.json')) {
      const parsed = ts.parseConfigFileTextToJson(name, text);
      diagnostics = parsed.error ? [parsed.error] : [];
    } else {
      const options = { noLib: true, noResolve: true, allowJs: true, jsx: ts.JsxEmit.Preserve };
      const host = ts.createCompilerHost(options);
      host.getSourceFile = file => file === name ? ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true) : undefined;
      host.fileExists = file => file === name;
      host.readFile = file => file === name ? text : undefined;
      const program = ts.createProgram([name], options, host);
      diagnostics = program.getSyntacticDiagnostics();
    }
    for (const diagnostic of diagnostics) {
      const position = diagnostic.file && diagnostic.start !== undefined
        ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : null;
      const location = position ? `${position.line + 1}:${position.character + 1}` : '';
      errors.push(`${name}${location ? ':' + location : ''}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
    }
  }
  process.stdout.write(JSON.stringify(errors));
});
