// Static gate for ExtendScript that the server sends to InDesign.
//
// InDesign runs scripts in ExtendScript, an ECMAScript 3 engine. Two kinds of
// mistakes slip through a Node.js-based simulation because Node is far newer:
//   1. syntax that ES3 does not have (arrow functions, let/const, template
//      literals, trailing commas in object literals, getters, reserved words
//      as property names, ...), and
//   2. ES5+ library calls that ExtendScript lacks (Array.prototype.indexOf /
//      forEach / map / filter / reduce, String.prototype.trim, JSON,
//      Object.keys, Array.isArray, Date.now, Function.prototype.bind, ...).
// lintExtendScript() parses the source strictly as ES3 with acorn and walks the
// syntax tree for those calls. It returns a list of problems (empty when the
// script is acceptable). It cannot know a value's type, so `.indexOf(` is
// accepted only on an explicit string: String(x).indexOf(...) or a literal.
"use strict";
const acorn = require("acorn");
const walk = require("acorn-walk");

// Methods that exist only from ES5 (or later) on the built-in prototypes.
const ES5_METHODS = new Set([
  "forEach", "map", "filter", "reduce", "reduceRight", "some", "every",
  "trim", "trimStart", "trimEnd", "trimLeft", "trimRight",
  "bind", "includes", "startsWith", "endsWith", "padStart", "padEnd", "repeat",
  "find", "findIndex", "findLast", "findLastIndex", "fill", "flat", "flatMap",
  "codePointAt", "normalize", "toISOString", "toJSON", "at",
]);
// Array methods that also exist on String in ES3; allowed only on explicit strings.
const STRING_ONLY_SAFE = new Set(["indexOf", "lastIndexOf"]);
// Globals and static members that ExtendScript does not provide.
const FORBIDDEN_GLOBALS = new Set(["JSON", "Promise", "Symbol", "Map", "Set", "WeakMap", "WeakSet", "Proxy", "Reflect"]);
const FORBIDDEN_STATICS = {
  Object: new Set(["keys", "values", "entries", "create", "defineProperty", "defineProperties", "getPrototypeOf",
    "getOwnPropertyNames", "getOwnPropertyDescriptor", "freeze", "seal", "isFrozen", "assign", "is", "fromEntries"]),
  Array: new Set(["isArray", "from", "of"]),
  Date: new Set(["now"]),
  Number: new Set(["isInteger", "isFinite", "isNaN", "parseFloat", "parseInt", "EPSILON", "MAX_SAFE_INTEGER"]),
  String: new Set(["fromCodePoint", "raw"]),
  Math: new Set(["trunc", "sign", "log10", "log2", "hypot", "cbrt", "clz32", "fround", "imul"]),
};

function propertyName(member) {
  if (!member.computed && member.property.type === "Identifier") return member.property.name;
  if (member.computed && member.property.type === "Literal" && typeof member.property.value === "string") return member.property.value;
  return null;
}

function isExplicitString(node) {
  if (node.type === "Literal" && typeof node.value === "string") return true;
  return node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "String";
}

/** Return the ES3 problems in `source`, each as "line N: message". */
function lintExtendScript(source) {
  let ast;
  try {
    // allowReserved "never" also rejects reserved words used as property names
    // (o.default, {class: 1}), which ES3 does not allow.
    ast = acorn.parse(source, { ecmaVersion: 3, allowReserved: "never", locations: true, sourceType: "script" });
  } catch (error) {
    return ["ES3 syntax error: " + error.message];
  }
  const problems = [];
  const report = (node, message) => problems.push("line " + node.loc.start.line + ": " + message);
  const declared = new Set();
  walk.full(ast, node => {
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier") declared.add(node.id.name);
    if (node.type === "FunctionDeclaration" && node.id) declared.add(node.id.name);
  });
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type === "Identifier" && FORBIDDEN_GLOBALS.has(node.name) && !declared.has(node.name)) {
      const parent = ancestors[ancestors.length - 2];
      const isPropertyName = parent &&
        ((parent.type === "MemberExpression" && parent.property === node && !parent.computed) ||
          (parent.type === "Property" && parent.key === node));
      if (!isPropertyName) report(node, node.name + " is not available in ExtendScript (ES3)");
    }
    if (node.type !== "MemberExpression") return;
    const name = propertyName(node);
    if (name === null) return;
    if (node.object.type === "Identifier" && FORBIDDEN_STATICS[node.object.name]?.has(name) && !declared.has(node.object.name)) {
      report(node, node.object.name + "." + name + " is not available in ExtendScript (ES3)");
    }
  });
  walk.full(ast, node => {
    if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return;
    const name = propertyName(node.callee);
    if (name === null) return;
    if (ES5_METHODS.has(name)) report(node, "." + name + "() is an ES5+ method that ExtendScript (ES3) lacks");
    if (STRING_ONLY_SAFE.has(name) && !isExplicitString(node.callee.object)) {
      report(node, "." + name + "() is allowed only on an explicit string, for example String(value)." + name + "(...); arrays have no " + name + " in ExtendScript (ES3)");
    }
  });
  return problems;
}

module.exports = { lintExtendScript };
