import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const executable = process.platform === "win32" ? "corepack.cmd" : "corepack";
const children = new Set();
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (process.platform === "win32") child.kill("SIGTERM");
    else {
      try { process.kill(-child.pid, "SIGTERM"); }
      catch (error) { if (error.code !== "ESRCH") console.error(error.message); }
    }
  }
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop());

function run(script) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ["pnpm", "run", script], {
      cwd: root, stdio: "inherit", detached: process.platform !== "win32",
    });
    children.add(child);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      children.delete(child);
      if (stopping || code === 0) resolve();
      else reject(new Error(`${script} exited (${code ?? signal})`));
    });
  });
}

try {
  for (const port of [4280, 5278, 5277]) {
    await new Promise((resolve, reject) => {
      const probe = createServer();
      probe.once("error", () => reject(new Error(`127.0.0.1:${port} is already in use; stop that service before starting WebCg-k.`)));
      probe.listen(port, "127.0.0.1", () => probe.close(resolve));
    });
  }
  await run("local:setup");
  if (!stopping) {
    console.info("Studio: http://127.0.0.1:5278/login/ | local credentials: .local/v2/login.txt");
    console.info("Ctrl+C stops apps. Stop DB/Auth separately with: corepack pnpm local:stop");
    await Promise.all(["dev:v2:local:api", "dev:v2:local:studio", "dev:v2:renderer"].map(run));
  }
} catch (error) {
  console.error(error.message);
  stop(1);
}
