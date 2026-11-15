import type { PlayoutCommandFailureDetail } from "@webcg/contracts";
import type { Diagnostic } from "../index";

const failureCode = /^[a-z][a-z0-9_]{0,63}$/;

/** Keeps a layer's diagnostics across the composite output boundary. */
export class OutputPreparationError extends Error {
  constructor(
    message: string,
    readonly diagnostics: Diagnostic[],
  ) {
    super(message);
  }
}

/** Only a code and bounded diagnostic text leave the output window, never a raw exception. */
export function outputFailureDetail(result: {
  reason?: string;
  diagnostics?: Diagnostic[];
}): PlayoutCommandFailureDetail | undefined {
  const diagnostic = result.diagnostics?.find((item) =>
    failureCode.test(item.code),
  );
  if (diagnostic) {
    const message = diagnostic.message.trim().slice(0, 200);
    return { code: diagnostic.code, ...(message ? { message } : {}) };
  }
  const code = result.reason?.split(":", 1)[0]?.trim();
  return code && failureCode.test(code) ? { code } : undefined;
}
