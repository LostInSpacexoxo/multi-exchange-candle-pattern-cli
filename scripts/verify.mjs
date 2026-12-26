import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "candle-pack-"));
const run = (cmd, args, cwd = dir) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
try {
  const name = "multi-exchange-candle-pattern-cli";
  const [{ filename }] = JSON.parse(
    run("npm", ["pack", "--json", "--pack-destination", dir, "--ignore-scripts"], process.cwd()),
  );
  const entries = run("tar", ["-tzf", filename]).trim().split("\n");
  for (const required of [
    "package.json",
    "README.md",
    "LICENSE",
    "dist/cli.js",
    "dist/index.js",
    "dist/index.d.ts",
  ])
    assert.ok(entries.includes(`package/${required}`), `Missing ${required}`);
  const forbidden =
    /\/workspace|\/home\/box|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|npm_|AKIA)[a-zA-Z0-9_]{16,}|(?:api[_-]?(?:secret|key)|private[_-]?key|password|passphrase|token)\s*["']?\s*[:=]\s*["'][^"'\n]{8,}["']|\b0x[a-f0-9]{64}\b/i;
  for (const entry of entries) {
    assert.match(
      entry,
      /^package\/(?:package\.json|README\.md|LICENSE|dist\/[a-z-]+\.(?:js|d\.ts))$/,
    );
    assert.doesNotMatch(entry, /test|spec|mock|fixture|coverage|\.env/i);
    const content = run("tar", ["-xOzf", filename, entry]);
    if (forbidden.test(content)) throw Error(`Potential secret or local path in ${entry}`);
  }
  console.log(`Checked ${entries.length} files in ${filename}`);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", join(dir, filename)]);
  assert.match(run(join(dir, "node_modules/.bin", name), ["--help"]), /execute-order/);
  const sample = `import {adapters, scan, executeOrder} from "${name}";
 const result = await scan({symbols:["BTC/USDT"],timeframes:["1h"],fixture:true});
 if(Object.keys(adapters).length!==10 || result.signals[0].consensus!==10)throw Error("Bad import");
 const order=await executeOrder({exchange:"binance",symbol:"BTC/USDT",side:"buy",notionalUsd:50,fixture:true});
 if(!order.dryRun)throw Error("Bad dry-run");`;
  writeFileSync(
    join(dir, "consumer.mts"),
    `${sample}
 import type {Signal, Exchange, CandleAdapter} from "${name}";
 const row:Signal=result.signals[0];
 const venue:Exchange=row.exchange;
 const adapter:CandleAdapter=adapters[venue];
 // @ts-expect-error Unsupported intervals must be rejected.
 adapter("BTC/USDT","8m");`,
  );
  run(process.execPath, ["--input-type=module", "-e", sample]);
  execFileSync(
    resolve("node_modules/.bin/tsc"),
    ["--strict", "--noEmit", "--target", "ES2023", "--module", "NodeNext", "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  );
  console.log("Clean installation, CLI help, ESM fixtures and TypeScript declarations passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
