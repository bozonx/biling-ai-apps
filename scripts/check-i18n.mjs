import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const web = fileURLToPath(new URL("../apps/web/", import.meta.url));
const require = createRequire(join(web, "package.json"));
const { parse } = require("vue/compiler-sfc");
const references = new Map();
const problems = [];
const disabledFallbacks = new Set();

function addReference(key, location) {
  if (!references.has(key)) references.set(key, location);
}

function functionName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
}

function checkKey(node, location) {
  if (node && ts.isStringLiteralLike(node)) {
    addReference(node.text, location);
    return;
  }
  problems.push(`${location}: expected a literal translation key`);
}

function checkTranslationKey(node, location) {
  if (ts.isParenthesizedExpression(node)) {
    checkTranslationKey(node.expression, location);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    checkTranslationKey(node.whenTrue, location);
    checkTranslationKey(node.whenFalse, location);
    return;
  }
  if (
    ts.isCallExpression(node) &&
    ["localeKey", "localeKeyFor", "errorMessageKey"].includes(
      functionName(node.expression),
    )
  ) {
    return;
  }
  if (
    ts.isPropertyAccessExpression(node) &&
    (node.name.text === "labelKey" ||
      ["admin.error", "item.label"].includes(node.getText()))
  ) {
    return;
  }
  checkKey(node, location);
}

function scanCode(code, filename, firstLine = 1, config = false) {
  const source = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  function visit(node) {
    const { line } = source.getLineAndCharacterOfPosition(
      node.getStart(source),
    );
    const location = `${filename}:${firstLine + line}`;
    if (
      ts.isBinaryExpression(node) &&
      [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(
        node.operatorToken.kind,
      ) &&
      ts.isCallExpression(node.left) &&
      ["t", "$t"].includes(functionName(node.left.expression))
    ) {
      problems.push(`${location}: translation defaults are disabled`);
    }
    if (config && ts.isPropertyAssignment(node)) {
      const name =
        ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)
          ? node.name.text
          : undefined;
      if (["fallbackLocale", "fallbackRoot", "fallbackFormat"].includes(name)) {
        if (node.initializer.kind === ts.SyntaxKind.FalseKeyword) {
          disabledFallbacks.add(name);
        } else {
          problems.push(`${location}: ${name} must be false`);
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const name = functionName(node.expression);
      const [key, ...options] = node.arguments;
      if (name === "t" || name === "$t") {
        if (key) checkTranslationKey(key, location);
        else checkKey(key, location);
        if (
          options.some(
            (option) =>
              ts.isStringLiteralLike(option) ||
              ts.isTemplateExpression(option) ||
              (ts.isObjectLiteralExpression(option) &&
                option.properties.some((property) =>
                  ["default", '"default"', "'default'"].includes(
                    property.name?.getText(),
                  ),
                )),
          )
        ) {
          problems.push(`${location}: translation defaults are disabled`);
        }
      }
      if (name === "te" || name === "$te") {
        problems.push(
          `${location}: use a translation key directly instead of checking the dictionary`,
        );
      }
      if (name === "localeKey") checkKey(key, location);
      if (name === "defineLocaleKeys") {
        if (key && ts.isObjectLiteralExpression(key)) {
          for (const entry of key.properties) {
            checkKey(
              ts.isPropertyAssignment(entry) ? entry.initializer : undefined,
              location,
            );
          }
        } else {
          problems.push(
            `${location}: defineLocaleKeys requires an object of literal keys`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
}

function scanTemplate(node, filename) {
  if (node.type === 5) {
    scanCode(node.content.content, filename, node.content.loc.start.line);
  }
  for (const prop of node.props ?? []) {
    if (prop.type === 7) {
      if (prop.name === "t") {
        problems.push(
          `${filename}:${prop.loc.start.line}: use t() for translations`,
        );
      }
      if (prop.exp)
        scanCode(prop.exp.content, filename, prop.exp.loc.start.line);
      if (prop.arg && !prop.arg.isStatic) {
        scanCode(prop.arg.content, filename, prop.arg.loc.start.line);
      }
    } else if (
      prop.name === "keypath" &&
      ["i18n-t", "I18nT"].includes(node.tag)
    ) {
      if (prop.value)
        addReference(prop.value.content, `${filename}:${prop.loc.start.line}`);
    }
  }
  for (const child of node.children ?? []) {
    if (typeof child === "object") scanTemplate(child, filename);
  }
}

for (const file of ["i18n/i18n.config.ts", "nuxt.config.ts"]) {
  const path = join(web, file);
  scanCode(readFileSync(path, "utf8"), relative(process.cwd(), path), 1, true);
}
for (const option of ["fallbackLocale", "fallbackRoot"]) {
  if (!disabledFallbacks.has(option)) {
    problems.push(`Set ${option} to false in the i18n configuration`);
  }
}

const app = join(web, "app");
for (const file of readdirSync(app, { recursive: true, withFileTypes: true })) {
  if (!file.isFile() || !/\.(vue|[jt]sx?)$/.test(file.name)) continue;
  const path = join(file.parentPath, file.name);
  const filename = relative(process.cwd(), path);
  const code = readFileSync(path, "utf8");
  if (!file.name.endsWith(".vue")) {
    scanCode(code, filename);
    continue;
  }
  const { descriptor, errors } = parse(code, { filename });
  for (const error of errors) problems.push(`${filename}: ${error}`);
  for (const script of [descriptor.script, descriptor.scriptSetup]) {
    if (script) scanCode(script.content, filename, script.loc.start.line);
  }
  if (descriptor.template?.ast) scanTemplate(descriptor.template.ast, filename);
}

function getDictionaryKeys(source, locale) {
  const messages = JSON.parse(source);
  function visit(node, prefix) {
    if (!node || !ts.isObjectLiteralExpression(node)) return;
    const names = new Set();
    for (const property of node.properties) {
      const name = property.name.text;
      const key = prefix + name;
      if (names.has(name)) problems.push(`${locale}: duplicate "${key}"`);
      if (name.includes("."))
        problems.push(`${locale}: use nested objects for "${key}"`);
      names.add(name);
      visit(property.initializer, key + ".");
    }
  }
  for (const statement of ts.parseJsonText(locale, source).statements) {
    visit(statement.expression, "");
  }
  return flatten(messages, locale);
}

function flatten(messages, locale, prefix = "") {
  const keys = new Set();
  for (const [name, value] of Object.entries(messages)) {
    const key = prefix + name;
    if (typeof value === "string" && value.trim()) {
      keys.add(key);
    } else if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length
    ) {
      for (const child of flatten(value, locale, key + ".")) keys.add(child);
    } else {
      problems.push(`${locale}: "${key}" must be a non-empty translation`);
    }
  }
  return keys;
}

for (const locale of ["en-US", "ru"]) {
  const source = readFileSync(
    join(web, "i18n/locales", `${locale}.json`),
    "utf8",
  );
  const keys = getDictionaryKeys(source, locale);
  for (const [key, location] of references) {
    if (!keys.has(key))
      problems.push(`${locale}: missing "${key}" (${location})`);
  }
  for (const key of keys) {
    if (!references.has(key)) problems.push(`${locale}: unused "${key}"`);
  }
}

if (problems.length) {
  console.error(problems.sort().join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Checked ${references.size} translation keys in en-US and ru.`);
}
