#!/usr/bin/env node
// Run every query in scripts/analytics-queries.sql and print readable tables.
//
// Wrangler's remote `d1 execute --file` import mode only reports a summary
// ("Total queries executed"), so this script sends each query separately and
// formats the returned rows.
//
// Usage:
//   npm run analytics:report
//   npm run analytics:report -- --local
//   npm run analytics:report -- --json

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sqlPath = join(root, "scripts", "analytics-queries.sql");
const wranglerBin = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const database = "boardle-analytics";

function parseQueries(source) {
  const queries = [];
  let title = null;
  let sqlLines = [];

  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("--")) {
      const comment = trimmed.replace(/^--\s?/, "").trim();
      if (/^\d+\./.test(comment)) {
        title = comment;
      } else if (title && comment) {
        title = `${title} ${comment}`;
      }
      continue;
    }
    if (!trimmed) {
      if (sqlLines.length) sqlLines.push("");
      continue;
    }
    sqlLines.push(line);
    if (trimmed.endsWith(";")) {
      const sql = sqlLines.join("\n").replace(/;\s*$/, "").trim();
      if (sql) queries.push({ title: title ?? `Query ${queries.length + 1}`, sql });
      title = null;
      sqlLines = [];
    }
  }

  if (sqlLines.join("").trim()) {
    throw new Error("SQL file has a statement without a trailing semicolon");
  }
  return queries;
}

function parseWranglerJson(stdout) {
  const start = stdout.indexOf("[");
  const end = stdout.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`Could not find JSON output from Wrangler:\n${stdout}`);
  }
  const parsed = JSON.parse(stdout.slice(start, end + 1));
  return parsed[0];
}

function runQuery(sql, { local }) {
  const args = [wranglerBin, "d1", "execute", database];
  args.push(local ? "--local" : "--remote");
  args.push("--json", "--command", sql);

  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    maxBuffer: 20 * 1024 * 1024,
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `Wrangler failed (exit ${result.status}):\n${result.stderr || result.stdout}`
    );
  }
  return parseWranglerJson(result.stdout);
}

function printTable(rows, maxWidth = 36) {
  if (!rows || !rows.length) {
    console.log("  (no rows)");
    return;
  }
  const columns = Object.keys(rows[0]);
  const values = rows.map((row) =>
    columns.map((column) => {
      const value = row[column];
      if (value === null || value === undefined) return "";
      return String(value);
    })
  );
  const widths = columns.map((column, index) => {
    const widest = Math.max(
      column.length,
      ...values.map((row) => row[index].length)
    );
    return Math.min(widest, maxWidth);
  });
  const clip = (text, width) =>
    text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;
  const formatRow = (row) =>
    row
      .map((value, index) => clip(value, widths[index]).padEnd(widths[index]))
      .join("  ");

  console.log(`  ${formatRow(columns)}`);
  console.log(`  ${widths.map((width) => "-".repeat(width)).join("  ")}`);
  for (const row of values) console.log(`  ${formatRow(row)}`);
}

function main() {
  const args = new Set(process.argv.slice(2));
  const local = args.has("--local");
  const json = args.has("--json");
  const queries = parseQueries(readFileSync(sqlPath, "utf8"));

  console.log(
    `Running ${queries.length} analytics queries against ${
      local ? "local" : "remote"
    } D1 database "${database}"...`
  );

  const summaries = [];
  for (const [index, query] of queries.entries()) {
    const response = runQuery(query.sql, { local });
    const rows = response.results ?? [];
    summaries.push({ title: query.title, rows });
    if (!json) {
      console.log(`\n${query.title}`);
      printTable(rows);
    }
  }

  if (json) {
    console.log(JSON.stringify(summaries, null, 2));
  } else {
    console.log("\nDone.");
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
