export class Fault extends Error {
  code: string;
  retryable: boolean;
  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}
export function fault(error: unknown) {
  if (error instanceof Fault) return error;
  if (error instanceof Error && error.name === "AbortError")
    return new Fault("CANCELLED", "Operation cancelled.");
  return new Fault(
    "INTERNAL_ERROR",
    "Operation failed. Contact the operator with the request ID.",
  );
}
export function ensure(
  test: unknown,
  code: string,
  message: string,
): asserts test {
  if (!test) throw new Fault(code, message);
}
