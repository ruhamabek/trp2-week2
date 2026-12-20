import ts from "typescript";

// Replace single-input amount parsers, including renamed generated copies.
// Avoid changing unrelated number extraction (dates, identifiers, quantities).
export function useSharedMoneyParser(source: string): string {
  const file = ts.createSourceFile("app.ts", source, ts.ScriptTarget.Latest, true);
  const edits: { start: number; end: number; text: string }[] = [];
  let alias = "sharedUsdCents";
  while (source.includes(alias)) alias += "_";
  for (const node of file.statements) {
    const fn = ts.isFunctionDeclaration(node) ? node :
      ts.isVariableStatement(node) && node.declarationList.declarations.length === 1
        ? node.declarationList.declarations[0].initializer : undefined;
    if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
        !fn.body || fn.parameters.length !== 1 || fn.asteriskToken ||
        fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) continue;
    const name = ts.isVariableStatement(node) ? node.declarationList.declarations[0].name.getText(file) : fn.name?.text;
    const param = fn.parameters[0];
    if (!name || !ts.isIdentifier(param.name) || param.dotDotDotToken) continue;
    const body = fn.body.getText(file);
    if (/^\{ return sharedUsdCents_*\(/.test(body)) continue;
    const extracts = /[.](match|exec)\s*\(/.test(body) && /\*\s*100\b/.test(body);
    if (!/^(explicit|parse)UsdCents$/i.test(name) &&
        !(extracts && /cents|money|amount|refund/i.test(name))) continue;
    edits.push({ start: fn.body.getStart(file), end: fn.body.end,
      text: "{ return " + alias + "(" + param.name.text + "); }" });
  }
  if (!edits.length) return source;
  for (const edit of edits.reverse()) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  return 'import { explicitUsdCents as '+alias+' } from "./lib/llm.ts";\n'+source;
}
