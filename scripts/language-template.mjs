// Run from a checkout with npm ci. Only read source literals, never a running instance's data.
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";

const web = new URL("../packages/channel-web/public/", import.meta.url);
const keys = new Set();

for (const file of readdirSync(web).filter(name => name.endsWith(".js"))) {
  const code = readFileSync(new URL(file, web), "utf8");
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
  const translators = new Set(file === "i18n.js" ? ["t"] : []);
  const pairs = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== "./i18n.js") continue;
    const imports = statement.importClause?.namedBindings;
    if (imports && ts.isNamedImports(imports)) {
      for (const spec of imports.elements) if ((spec.propertyName ?? spec.name).text === "t") translators.add(spec.name.text);
    }
  }

  function fail(node, reason) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    throw new Error(`${file}:${line + 1} ${reason}`);
  }

  function collect(node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      // Includes shared default prompts used as t(...pair).
      if (ts.isArrayLiteralExpression(node.initializer)) pairs.set(node.name.text, node.initializer.elements);
      if (file === "i18n.js" && ["shell", "diagnostics"].includes(node.name.text)) {
        // The dictionaries may be wrapped in Object.entries or a Map.
        function dictionary(item) {
          if (ts.isPropertyAssignment(item) && ts.isStringLiteralLike(item.initializer)) keys.add(item.initializer.text);
          ts.forEachChild(item, dictionary);
        }
        dictionary(node.initializer);
      }
    }
    if (ts.isObjectLiteralExpression(node) && node.properties.some(p => p.name?.text === "zh")) {
      const en = node.properties.find(p => p.name?.text === "en")?.initializer;
      if (en && ts.isStringLiteralLike(en)) keys.add(en.text);
    }

    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && translators.has(node.expression.text)) {
      let args = node.arguments;
      if (args.length === 1 && ts.isSpreadElement(args[0])) args = pairs.get(args[0].expression.text) ?? args;
      const en = args[1];
      // These labels are read from the bilingual rows in avatars.js above.
      if (file === "crew.js" && en && !ts.isStringLiteralLike(en) && (en.text === "en" || en.name?.text === "en")) return;
      if (!en || !ts.isStringLiteralLike(en)) fail(node, "Use a literal English key with {0}, {1}, … for values.");
      const slots = new Set(Array.from(en.text.matchAll(/\{(\d+)\}/g), m => m[1]));
      if (slots.size !== args.length - 2 || args.slice(2).some((_, i) => !slots.has(String(i)))) {
        fail(node, "Translation placeholders must match the supplied values.");
      }
      if (en.text && en.text !== "{0}") keys.add(en.text);
    }
    ts.forEachChild(node, collect);
  }
  collect(source);
}

const messages = Object.fromEntries([...keys].sort().map(key => [key, ""]));
console.log(JSON.stringify({ version: 1, locale: "fr", name: "Français", messages }, null, 2));
