/** Shared error identity without importing the protocol schemas. */
export class CrossnodeError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
