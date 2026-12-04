import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Plural: ({ value, other }: { value: number; other: string }) => other.replace("#", String(value)),
  Trans: ({ children }: { children: React.ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => text + part + (values[index] ?? ""), ""),
  }),
}));

import { PlanBox } from "./PlanBox";

const steps = [
  { content: "Look at the code", status: "completed" as const },
  { content: "Write the change", status: "in_progress" as const },
  { content: "Run the tests", status: "pending" as const },
];

describe("PlanBox", () => {
  it("marks each step by its status", () => {
    const html = renderToStaticMarkup(<PlanBox steps={steps} runningHelpers={0} live />);
    expect(html).toContain('data-status="completed"');
    expect(html).toContain('data-status="in_progress"');
    expect(html).toContain('data-status="pending"');
    expect(html).toContain("animate-spin");
  });

  it("shows running helpers under the step in progress", () => {
    const html = renderToStaticMarkup(<PlanBox steps={steps} runningHelpers={3} live />);
    expect(html).toContain("3 subagents working");
  });

  it("names each step's state on its mark, leaving the step's text readable", () => {
    const html = renderToStaticMarkup(<PlanBox steps={steps} runningHelpers={3} live />);
    expect(html).toContain('role="img" aria-label="Done"');
    expect(html).toContain('role="img" aria-label="In progress"');
    expect(html).toContain('role="img" aria-label="Pending"');
    // A label on the row would hide the step and its helper line from screen readers.
    expect(html).not.toMatch(/<li[^>]*aria-label/);
  });

  it("stops the spinner once the turn is over", () => {
    const html = renderToStaticMarkup(<PlanBox steps={steps} runningHelpers={0} live={false} />);
    expect(html).not.toContain("animate-spin");
    expect(html).not.toContain("subagents working");
  });

  it("labels a blocked step and shows why", () => {
    const html = renderToStaticMarkup(
      <PlanBox
        steps={[
          {
            content: "Run the auth tests",
            status: "blocked",
            waitingOn: { kind: "user" },
            reason: "Needs the test login",
          },
        ]}
        runningHelpers={0}
        live
      />,
    );
    expect(html).toContain('data-status="blocked"');
    expect(html).toContain('role="img" aria-label="Blocked"');
    expect(html).toContain("Needs the test login");
  });

  it("shows nothing for a cleared list", () => {
    expect(renderToStaticMarkup(<PlanBox steps={[]} runningHelpers={0} live />)).toBe("");
  });
});
