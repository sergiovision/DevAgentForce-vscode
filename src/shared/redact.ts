/** Last line of defence: masks anything shaped like a bearer or editor token. */
export function redact(line: string): string {
  return line.replace(/\b(dfe_|dft_)[A-Za-z0-9_-]+/g, '$1***').replace(/(Bearer\s+)\S+/gi, '$1***');
}
