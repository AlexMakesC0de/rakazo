import { describe, expect, it } from "vitest";
import { watcherEnabled } from "./watcher-mode.js";

describe("watcherEnabled", () => {
  it("is off unless WATCHER_MODE is on", () => {
    expect(watcherEnabled({})).toBe(false);
    expect(watcherEnabled({ WATCHER_MODE: "off" })).toBe(false);
    expect(watcherEnabled({ WATCHER_MODE: " ON " })).toBe(true);
  });

  it("refuses any other value", () => {
    expect(() => watcherEnabled({ WATCHER_MODE: "yes" })).toThrow("WATCHER_MODE must be on or off");
  });
});
