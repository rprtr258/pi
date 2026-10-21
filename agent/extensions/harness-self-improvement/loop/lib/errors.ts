/**
 * Canonical error-message extraction for console output and ledger reasons:
 * an Error contributes its message, anything else its string form.
 */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
