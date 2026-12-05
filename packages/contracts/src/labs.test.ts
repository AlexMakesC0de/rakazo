import { describe, expect, it } from "vitest";
import { CHAT_DETAIL_LABS, isChatDetailLab, parseLabs, withLab } from "./labs.js";

describe("chat detail labs", () => {
  it("parses the four switches and drops unknown values", () => {
    expect(
      parseLabs(["task_list", "step_details", "nope", "plain_replies", "next_step_box"]),
    ).toEqual(["step_details", "plain_replies", "next_step_box", "task_list"]);
  });

  it("turns one on or off and keeps the rest", () => {
    expect(withLab(["board", "task_list"], "step_details", true)).toEqual([
      "board",
      "step_details",
      "task_list",
    ]);
    expect(withLab(["board", "task_list"], "task_list", false)).toEqual(["board"]);
  });

  it("names exactly the four chat switches", () => {
    expect(CHAT_DETAIL_LABS).toEqual([
      "step_details",
      "plain_replies",
      "next_step_box",
      "task_list",
    ]);
    expect(isChatDetailLab("board")).toBe(false);
    expect(isChatDetailLab("plain_replies")).toBe(true);
  });
});
