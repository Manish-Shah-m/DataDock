/** Remove credentials and obviously sensitive literals before anything is persisted in logs/history. */
export function redactStatement(stmt: string): string {
  let s = stmt.replace(/([a-z][a-z0-9+.-]*:\/\/)([^:@/\s'"]+)(:[^@/\s'"]*)?@/gi, "$1***@");
  const sensitive = /(password|passwd|pwd|secret|token|api[_-]?key|credential|private[_-]?key|ssn|card_?number|cvv)/i;
  if (sensitive.test(s)) {
    // Mask every string literal when the statement touches sensitive-looking names.
    s = s.replace(/'(?:[^'\\]|\\.|'')*'/g, "'***'");
    s = s.replace(/("[^"]*(?:password|passwd|secret|token|api[_-]?key)[^"]*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi, '$1"***"');
  }
  return s.length > 20000 ? s.slice(0, 20000) + " …[truncated]" : s;
}

