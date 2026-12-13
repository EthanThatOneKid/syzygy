// Cloudflare Workers smoke test. Starts `wrangler dev` on smoke-worker.jsonc
// (workerd, local only, no account, no nodejs_compat), requests the Worker
// and checks its answer. Wrangler fails to bundle if the Worker needs a Node
// built-in.
//
//   node smoke-worker-run.mjs
import { spawn } from "node:child_process";

const port = 8799;
const windows = process.platform === "win32";
const wrangler = spawn(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "dev", "-c", "smoke-worker.jsonc"]
    .concat(["--ip", "127.0.0.1", "--port", String(port)])
    .concat(["--show-interactive-dev-session=false"]),
  {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  },
);
const exited = new Promise((resolve) => wrangler.on("exit", resolve));

let result;
try {
  const deadline = Date.now() + 120_000;
  while (!result) {
    if (Date.now() > deadline) throw new Error("wrangler dev did not answer");
    if (wrangler.exitCode !== null) {
      throw new Error(`wrangler dev exited with ${wrangler.exitCode}`);
    }
    try {
      result = await (await fetch(`http://127.0.0.1:${port}/`)).json();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
} finally {
  // taskkill /T also stops workerd, which wrangler started.
  if (windows) spawn("taskkill", ["/pid", String(wrangler.pid), "/T", "/F"]);
  else wrangler.kill();
  await exited;
}

if (!result.ok) {
  console.error("FAIL (workerd):", result.error);
  process.exit(1);
}
console.log(
  `ok (workerd): ${JSON.stringify(result.generateText)} with ${result.citedSpans} cited span(s); ` +
    `first quotes ${result.document}: ${JSON.stringify(result.quote)}`,
);
