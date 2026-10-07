import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = process.argv[2];
if (!root) throw new Error('Usage: node scripts/sync-stscript-metadata.mjs <SillyTavern directory>');
const types = { STRING: 'string', NUMBER: 'number', RANGE: 'range', BOOLEAN: 'bool', VARIABLE_NAME: 'varname', CLOSURE: 'closure', SUBCOMMAND: 'subcommand', LIST: 'list', DICTIONARY: 'dictionary' };
const commands = {};
const scripts = path.join(root, 'public/scripts');
const files = [...fs.readdirSync(scripts).filter(file => file.endsWith('.js')), 'extensions/regex/index.js', 'extensions/connection-manager/index.js', 'extensions/quick-reply/src/SlashCommandHandler.js'];
for (const file of files) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, 'public/scripts', file), 'utf8'), ts.ScriptTarget.Latest, true);
  const bindings = new Map();
  const scopes = [];
  const walk = (node, fn) => { fn(node); ts.forEachChild(node, child => walk(child, fn)); };
  walk(source, node => { if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) bindings.set(node.name.text, node.initializer); });
  function value(node, depth = 0) {
    if (!node || depth > 20) return undefined;
    const read = node => value(node, depth + 1);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node)) { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(node.text)) return scopes[i].get(node.text); return read(bindings.get(node.text)); }
    if (ts.isTaggedTemplateExpression(node)) return read(node.template);
    if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => (read(span.expression) ?? '') + span.literal.text).join('');
    if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(element => ts.isSpreadElement(element) ? read(element.expression) ?? [] : [read(element)]).filter(item => item !== undefined && !(typeof item === 'object' && item !== null && Object.hasOwn(item, 'value') && item.value === undefined));
    if (ts.isObjectLiteralExpression(node)) return Object.fromEntries(node.properties.filter(prop => ts.isPropertyAssignment(prop) && !['callback', 'enumProvider'].includes(prop.name.getText(source))).map(prop => [prop.name.getText(source).replace(/^['"]|['"]$/g, ''), read(prop.initializer)]).filter(([, val]) => val !== undefined));
    if (ts.isPropertyAccessExpression(node)) return node.expression.getText(source) === 'ARGUMENT_TYPE' ? types[node.name.text] : read(node.expression)?.[node.name.text];
    if (ts.isCallExpression(node) && node.expression.getText(source).endsWith('.fromProps')) return read(node.arguments[0]);
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'includes') { const list = read(node.expression.expression); return Array.isArray(list) ? list.includes(read(node.arguments[0])) : undefined; }
      const fn = ts.isIdentifier(node.expression) ? bindings.get(node.expression.text) : undefined;
      if (fn && ts.isArrowFunction(fn) && ts.isArrayLiteralExpression(fn.body)) {
        const scope = new Map();
        for (const [index, parameter] of fn.parameters.entries()) {
          const supplied = read(node.arguments[index]) ?? read(parameter.initializer) ?? {};
          if (ts.isObjectBindingPattern(parameter.name)) for (const binding of parameter.name.elements) scope.set(binding.name.getText(source), supplied[binding.propertyName?.getText(source) ?? binding.name.getText(source)] ?? read(binding.initializer));
          else scope.set(parameter.name.getText(source), supplied);
        }
        scopes.push(scope); try { return read(fn.body); } finally { scopes.pop(); }
      }
    }
    if (ts.isNewExpression(node)) {
      const name = node.expression.getText(source), args = node.arguments?.map(read) ?? [];
      if (name === 'SlashCommandEnumValue') return { value: args[0], description: args[1] ?? '' };
      const keys = name === 'SlashCommandNamedArgument' ? ['name', 'description', 'typeList', 'isRequired', 'acceptsMultiple', 'defaultValue', 'enumList', 'aliasList', 'enumProvider', 'forceEnum'] : ['description', 'typeList', 'isRequired', 'acceptsMultiple', 'defaultValue', 'enumList', 'enumProvider', 'forceEnum'];
      if (name.startsWith('SlashCommand')) return Object.fromEntries(keys.map((key, i) => [key, args[i]]).filter(([key, val]) => val !== undefined && key !== 'enumProvider'));
    }
    return undefined;
  }
  walk(source, node => {
    if (!ts.isCallExpression(node) || node.expression.getText(source) !== 'SlashCommandParser.addCommandObject') return;
    const declaration = value(node.arguments[0]);
    if (declaration?.name) commands[declaration.name] = declaration;
  });
}
fs.writeFileSync('src/core/stscript-native-metadata.ts', '// Syntax and help adapted from SillyTavern public/scripts command declarations (AGPL-3.0).\n// Attribution and license: stscript-parser.NOTICE.md and stscript-parser.LICENSE.\nexport const nativeCommandMetadata: Record<string, any> = ' + JSON.stringify(commands, null, 2) + ';\n');
console.log(`Updated metadata for ${Object.keys(commands).length} native commands.`);
