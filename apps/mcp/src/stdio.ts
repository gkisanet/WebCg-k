import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { WebCgApi } from "./api-client";
import { configFromEnvironment } from "./config";
import { failureCode } from "./errors";
import { createWebCgMcp } from "./server";

try {
  const api = new WebCgApi(configFromEnvironment());
  serveStdio(() => createWebCgMcp(api), {
    onerror: () => process.stderr.write("webcg: protocol_error\n"),
  });
} catch (error) {
  process.stderr.write(`webcg: ${failureCode(error)}\n`);
  process.exitCode = 1;
}
