import { describe, expect, it } from "vitest";
import { renderToolResult } from "../full-output-text.js";
import { jsonDigest } from "./json-digest.js";

const MIN_SHOWN = 5;

describe("jsonDigest", () => {
  it("shows a long connector list's keys, its first items and how many more there are", () => {
    const value = {
      total: 312,
      items: Array.from({ length: 312 }, (_, n) => ({
        id: `msg_${n}`,
        subject: `Invoice ${n} for March`,
        from: { name: "Example Sender", email: "sender@example.com" },
        body: "x".repeat(800),
      })),
    };
    const digest = jsonDigest(value, renderToolResult(value).length, 5_000);
    expect(digest!.length).toBeLessThanOrEqual(5_000);
    const shown = JSON.parse(digest!);
    expect(shown.total).toBe(312);
    expect(shown.items[0].from).toEqual({ name: "Example Sender", email: "sender@example.com" });
    expect(shown.items[0].body).toBe(`${"x".repeat(300)}... (500 more characters)`);
    expect(shown.items.at(-1)).toMatch(/^\.\.\. \d+ more items$/);
  });

  it("keeps a few items per list rather than going deeper with one", () => {
    const value = {
      events: Array.from({ length: 40 }, (_, n) => ({ id: n, detail: { note: "x".repeat(250) } })),
    };
    const shown = JSON.parse(jsonDigest(value, renderToolResult(value).length, 1_200)!);
    expect(shown.events.length).toBeGreaterThan(MIN_SHOWN);
  });

  it("stands in for nesting below six levels", () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    expect(JSON.parse(jsonDigest(deep, 10_000, 6_000)!).a.b.c.d.e.f).toBe("...");
  });

  it("shows empty lists and objects at the depth limit as they are", () => {
    const deep = { a: { b: { c: { d: { e: { list: [1], none: [], empty: {} } } } } } };
    expect(JSON.parse(jsonDigest(deep, 10_000, 6_000)!).a.b.c.d.e).toEqual({
      list: "...",
      none: [],
      empty: {},
    });
  });

  it("is null when the reduced JSON is not at most half the rendered text", () => {
    expect(jsonDigest({ a: 1 }, 10, 6_000)).toBeNull();
  });

  it("is null when even the top level's keys do not fit", () => {
    const wide = Object.fromEntries(Array.from({ length: 2_000 }, (_, n) => [`key_${n}`, n]));
    expect(jsonDigest(wide, 1_000_000, 1_000)).toBeNull();
  });
});
