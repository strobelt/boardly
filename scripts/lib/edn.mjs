// Minimal EDN reader/writer for the generated Boardly data files.
// It supports the subset we produce: maps, vectors, strings, keywords,
// numbers, booleans, nil and comments.

const DELIMITER = /[\s,[\]{}()";]/;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const KEYWORD = /^[A-Za-z_*+!?<>=$%&.#'-][\w*+!?<>=$%&.#'/-]*$/;

export function readEdn(text) {
  let i = 0;
  const length = text.length;

  function skip() {
    while (i < length) {
      const c = text[i];
      if (c === ";") {
        while (i < length && text[i] !== "\n") i++;
        continue;
      }
      if (/\s|,/.test(c)) {
        i++;
        continue;
      }
      break;
    }
  }

  function parseString() {
    i++;
    let out = "";
    while (i < length) {
      const c = text[i++];
      if (c === '"') return out;
      if (c !== "\\") {
        out += c;
        continue;
      }
      const escaped = text[i++];
      if (escaped === "n") out += "\n";
      else if (escaped === "r") out += "\r";
      else if (escaped === "t") out += "\t";
      else if (escaped === "b") out += "\b";
      else if (escaped === "f") out += "\f";
      else if (escaped === "u") {
        out += String.fromCharCode(parseInt(text.slice(i, i + 4), 16));
        i += 4;
      } else out += escaped;
    }
    throw new Error("Unterminated EDN string");
  }

  function parseKeyword() {
    i++;
    const start = i;
    while (i < length && !DELIMITER.test(text[i])) i++;
    return text.slice(start, i);
  }

  function parseToken() {
    const start = i;
    while (i < length && !DELIMITER.test(text[i])) i++;
    const token = text.slice(start, i);
    if (token === "nil") return null;
    if (token === "true") return true;
    if (token === "false") return false;
    if (NUMBER.test(token)) return Number(token);
    return token;
  }

  function parseVector(close) {
    i++;
    const values = [];
    while (true) {
      skip();
      if (text[i] === close) {
        i++;
        return values;
      }
      if (i >= length) throw new Error(`Unterminated ${close === "]" ? "vector" : "list"}`);
      values.push(parseValue());
    }
  }

  function parseMap() {
    i++;
    const value = {};
    while (true) {
      skip();
      if (text[i] === "}") {
        i++;
        return value;
      }
      if (i >= length) throw new Error("Unterminated map");
      const key = parseValue();
      const entry = parseValue();
      value[String(key)] = entry;
    }
  }

  function parseValue() {
    skip();
    const c = text[i];
    if (c === "{") return parseMap();
    if (c === "[") return parseVector("]");
    if (c === "(") return parseVector(")");
    if (c === '"') return parseString();
    if (c === ":") return parseKeyword();
    if (c === undefined) throw new Error("Unexpected end of EDN");
    return parseToken();
  }

  const result = parseValue();
  skip();
  return result;
}

function ednString(value) {
  return JSON.stringify(String(value))
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function ednKey(key) {
  return KEYWORD.test(key) ? `:${key}` : ednString(key);
}

export function writeEdn(value, { indent = 2 } = {}) {
  function render(node, level) {
    if (node === null || node === undefined) return "nil";
    if (typeof node === "boolean" || typeof node === "number") return String(node);
    if (typeof node === "string") return ednString(node);
    if (Array.isArray(node)) {
      if (!node.length) return "[]";
      const pad = " ".repeat(indent * level);
      const childPad = " ".repeat(indent * (level + 1));
      return (
        "[\n" +
        node.map((entry) => childPad + render(entry, level + 1)).join("\n") +
        "\n" +
        pad +
        "]"
      );
    }
    if (typeof node === "object") {
      const entries = Object.entries(node).filter(([, entry]) => entry !== undefined);
      if (!entries.length) return "{}";
      const pad = " ".repeat(indent * level);
      const childPad = " ".repeat(indent * (level + 1));
      return (
        "{\n" +
        entries
          .map(([key, entry]) => childPad + ednKey(key) + " " + render(entry, level + 1))
          .join("\n") +
        "\n" +
        pad +
        "}"
      );
    }
    throw new Error(`Cannot serialize ${typeof node} to EDN`);
  }

  return render(value, 0) + "\n";
}
