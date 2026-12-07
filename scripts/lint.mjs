import ts from 'typescript'

const files = process.argv.slice(2)
if (files.length === 0) throw new Error('Pass at least one TypeScript file to lint.')

const config = ts.getParsedCommandLineOfConfigFile('tsconfig.json', {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic(diagnostic) {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
  },
})
if (config.errors.length > 0) {
  throw new Error(config.errors.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n')).join('\n'))
}

const program = ts.createProgram(files, config.options)
const checker = program.getTypeChecker()

function isVoidExpression(expression) {
  const type = checker.getTypeAtLocation(expression)
  const members = type.isUnion() ? type.types : [type]
  return members.some((member) => (member.flags & ts.TypeFlags.Void) !== 0)
    && checker.isTypeAssignableTo(type, checker.getVoidType())
}

for (const file of files) {
  const source = program.getSourceFile(file)
  if (!source) throw new Error(`Could not read ${file}`)

  function visit(node) {
    const expression = ts.isReturnStatement(node) ? node.expression : undefined
    if (expression && isVoidExpression(expression)) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
      console.error(`${file}:${line + 1}:${character + 1}: Move the void expression before the return, then use a bare return.`)
      process.exitCode = 1
    }
    ts.forEachChild(node, visit)
  }

  ts.forEachChild(source, visit)
}
