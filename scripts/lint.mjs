import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const files = process.argv.slice(2).map((file) => ({ file, path: resolve(file) }))
if (files.length === 0) throw new Error('Pass at least one TypeScript file to lint.')

const config = ts.getParsedCommandLineOfConfigFile(resolve(root, 'tsconfig.json'), {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic(diagnostic) {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
  },
})
if (config.errors.length > 0) {
  throw new Error(config.errors.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n')).join('\n'))
}

const program = ts.createProgram(files.map(({ path }) => path), config.options)
const checker = program.getTypeChecker()
const moadaPath = realpathSync.native(resolve(root, 'src/moada.ts'))

function isVoidExpression(expression) {
  const type = checker.getTypeAtLocation(expression)
  const members = type.isUnion() ? type.types : [type]
  return members.some((member) => (member.flags & ts.TypeFlags.Void) !== 0)
    && checker.isTypeAssignableTo(type, checker.getVoidType())
}

function passesMotionClock(node) {
  if (!ts.isCallExpression(node) || node.arguments.length < 2) return false
  const declaration = checker.getResolvedSignature(node)?.declaration
  return declaration && ts.isFunctionDeclaration(declaration)
    && declaration.name?.text === 'createMoadaWithMotionSource'
    && realpathSync.native(declaration.getSourceFile().fileName) === moadaPath
}

for (const { file, path } of files) {
  const source = program.getSourceFile(path)
  if (!source) throw new Error(`Could not read ${file}`)

  function report(node, message) {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
    console.error(`${file}:${line + 1}:${character + 1}: ${message}`)
    process.exitCode = 1
  }

  function visit(node) {
    const expression = ts.isReturnStatement(node) ? node.expression : undefined
    if (expression && isVoidExpression(expression)) {
      report(node, 'Move the void expression before the return, then use a bare return.')
    }
    if (passesMotionClock(node)) {
      report(node, 'Omit the motion clock argument in production. Supply a clock only in tests.')
    }
    ts.forEachChild(node, visit)
  }

  ts.forEachChild(source, visit)
}
