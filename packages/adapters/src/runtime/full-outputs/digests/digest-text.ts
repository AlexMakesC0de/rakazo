import { sliceWellFormed } from "@rakazo/core";

/** The start of a text within `max` characters, ending at a line break when one is in reach. */
export function headLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const at = text.lastIndexOf("\n", max);
  return at > 0 ? text.slice(0, at) : sliceWellFormed(text, max);
}

/** The end of a text within `max` characters, starting after a line break when one is in reach. */
export function tailLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const from = text.length - max;
  const at = text.indexOf("\n", from);
  if (at !== -1 && at < text.length - 1) return text.slice(at + 1);
  const code = text.charCodeAt(from);
  return text.slice(code >= 0xdc00 && code <= 0xdfff ? from + 1 : from);
}

/** One line within `max` characters, ending in an ellipsis when cut. */
export function clipLine(line: string, max: number): string {
  return line.length <= max ? line : `${sliceWellFormed(line, max - 1)}…`;
}
