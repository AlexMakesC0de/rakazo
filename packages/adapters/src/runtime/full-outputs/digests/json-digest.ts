import { sliceWellFormed } from "@rakazo/core";
import {
  DIGEST_DEEPER,
  digestMoreCharacters,
  digestMoreItems,
} from "../../context/runtime-context.prompt.js";

export const JSON_DIGEST_MAX_DEPTH = 6;
export const JSON_DIGEST_STRING_CHARS = 300;
/** Array items tried at each depth, most first; the first count whose JSON fits is shown. */
const ITEM_COUNTS = [200, 100, 50, 20, 10, 5, 3, 1];
/** Going a level deeper never costs a list more than this many shown items. */
const MIN_ITEMS_DEEPER = 5;

function isEmpty(value: object): boolean {
  if (Array.isArray(value)) return value.length === 0;
  for (const _ in value) return false;
  return true;
}

/** `value` with strings cut, arrays cut to `items`, and containers at `depth` or below elided. */
function reduced(value: unknown, level: number, depth: number, items: number): unknown {
  if (typeof value === "string") {
    if (value.length <= JSON_DIGEST_STRING_CHARS) return value;
    const kept = sliceWellFormed(value, JSON_DIGEST_STRING_CHARS);
    return `${kept}${digestMoreCharacters(value.length - kept.length)}`;
  }
  if (!value || typeof value !== "object" || isEmpty(value)) return value;
  if (level >= depth) return DIGEST_DEEPER;
  if (Array.isArray(value)) {
    const shown = value.slice(0, items).map((item) => reduced(item, level + 1, depth, items));
    return value.length > items ? [...shown, digestMoreItems(value.length - items)] : shown;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, reduced(item, level + 1, depth, items)]),
  );
}

/**
 * The value as JSON within `budget` characters: every shown level keeps all its keys, at the
 * deepest level that still fits a few items per list, with as many items as fit there. Null when even the top level
 * does not fit, or when the digest is not at most half the rendered text.
 */
export function jsonDigest(value: unknown, renderedChars: number, budget: number): string | null {
  if (!value || typeof value !== "object") return null;
  let best: string | null = null;
  for (let depth = 1; depth <= JSON_DIGEST_MAX_DEPTH; depth++) {
    let fitted: string | undefined;
    for (const items of ITEM_COUNTS) {
      if (depth > 1 && items < MIN_ITEMS_DEEPER) break;
      const text = JSON.stringify(reduced(value, 0, depth, items));
      if (text.length <= budget) {
        fitted = text;
        break;
      }
    }
    if (fitted === undefined) break;
    best = fitted;
  }
  return best !== null && best.length * 2 <= renderedChars ? best : null;
}
