export class McpFailure extends Error {
  constructor(
    public readonly code: string,
    public readonly currentRevision?: number,
  ) {
    super(code);
  }
}

// Never forward upstream bodies, URLs, headers, credentials or raw exception messages.
export function failureCode(error: unknown): string {
  return error instanceof McpFailure ? error.code : "invalid_response";
}
