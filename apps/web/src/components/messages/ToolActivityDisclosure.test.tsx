// @vitest-environment jsdom

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The macro compiles away in the app build; tests run the source, so expand the
// plural by hand to assert the singular vs plural English forms.
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
  Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
    (value === 1 ? one : other).replace("#", String(value)),
}));

/** The words a reader sees, with each element's text as its own word. */
const visibleText = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

import {
  StandaloneToolActivity,
  ToolActivityDisclosure,
  ToolOnlyNarration,
  ToolSteps,
} from "./ToolActivityDisclosure";

function markup(props: {
  live: boolean;
  stepCount: number;
  durationMs?: number;
  steps?: Array<{ label: string; count: number }>;
}) {
  return renderToStaticMarkup(
    <ToolActivityDisclosure
      live={props.live}
      stepCount={props.stepCount}
      durationMs={props.durationMs}
    >
      <ToolSteps steps={props.steps ?? [{ label: "Shell", count: props.stepCount }]} />
    </ToolActivityDisclosure>,
  );
}

function stepsOf(n: number) {
  return Array.from({ length: n }, (_, i) => ({ label: `step-${i}`, count: 1 }));
}

const OPEN_TRIGGER = /aria-expanded="true"/;

function mountCard() {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (live: boolean, stepCount = 2) =>
    flushSync(() =>
      root.render(
        <ToolActivityDisclosure live={live} stepCount={stepCount}>
          <ToolSteps steps={stepsOf(stepCount)} />
        </ToolActivityDisclosure>,
      ),
    );
  const details = () => container.querySelector("button[aria-expanded]");
  const summary = () => container.querySelector<HTMLButtonElement>("button[aria-expanded]");
  return { render, details, summary, unmount: () => root.unmount() };
}

describe("ToolActivityDisclosure", () => {
  it("labels a finished card with the tool count and duration", () => {
    const html = markup({ live: false, stepCount: 2, durationMs: 12000 });
    expect(visibleText(html)).toContain("Done 2 tools 12s");
  });

  it("uses the singular for one tool", () => {
    expect(visibleText(markup({ live: false, stepCount: 1, durationMs: 850 }))).toContain(
      "Done 1 tool 850ms",
    );
    expect(visibleText(markup({ live: true, stepCount: 1 }))).toContain("Working… 1 tool");
  });

  it("omits the duration when it is not usable", () => {
    const html = markup({ live: false, stepCount: 3 });
    expect(visibleText(html)).toContain("Done 3 tools");
    expect(visibleText(html)).not.toMatch(/Done 3 tools \d/);
  });

  it("shows the live label while working", () => {
    const html = markup({ live: true, stepCount: 2 });
    expect(visibleText(html)).toContain("Working… 2 tools");
    expect(html).toContain('data-live="true"');
  });

  it("starts open while working", () => {
    expect(markup({ live: true, stepCount: 2 })).toMatch(OPEN_TRIGGER);
  });

  it("stays open after the run ends", () => {
    const html = renderToStaticMarkup(
      <ToolActivityDisclosure live={false} stepCount={1}>
        <span>rows</span>
      </ToolActivityDisclosure>,
    );
    expect(html).toMatch(OPEN_TRIGGER);
  });

  it("lists the tool rows once done", () => {
    expect(markup({ live: false, stepCount: 2 })).toContain("Shell ×2");
  });

  it("stays open when the run finishes", () => {
    const card = mountCard();
    card.render(true);
    expect(card.details()?.getAttribute("aria-expanded")).toBe("true");

    card.render(false);
    expect(card.details()?.getAttribute("aria-expanded")).toBe("true");
    expect(card.summary()?.textContent).toContain("Done2 tools");
    card.unmount();
  });

  it("keeps a manual collapse while more tools arrive in the same run", () => {
    const card = mountCard();
    card.render(true, 2);
    flushSync(() => card.summary()?.click());
    expect(card.details()?.getAttribute("aria-expanded")).toBe("false");

    card.render(true, 3);
    expect(card.details()?.getAttribute("aria-expanded")).toBe("false");
    expect(card.summary()?.textContent).toContain("Working…3 tools");

    card.render(false, 3);
    expect(card.details()?.getAttribute("aria-expanded")).toBe("false");
    card.unmount();
  });

  it("can still be collapsed and expanded by hand once done", () => {
    const card = mountCard();
    card.render(false);
    flushSync(() => card.summary()?.click());
    expect(card.details()?.getAttribute("aria-expanded")).toBe("false");

    card.render(false);
    expect(card.details()?.getAttribute("aria-expanded")).toBe("false");
    flushSync(() => card.summary()?.click());
    expect(card.details()?.getAttribute("aria-expanded")).toBe("true");
    card.unmount();
  });
});

describe("ToolSteps", () => {
  it("lists every live call of a step as its own row", () => {
    const html = renderToStaticMarkup(
      <ToolSteps
        steps={[{ label: "Run command", count: 2, inputs: ["git status", "git log -1"] }]}
        currentIndex={0}
      />,
    );
    expect(visibleText(html)).toContain("git status");
    expect(visibleText(html)).toContain("git log -1");
    expect(html).not.toContain('data-testid="tool-rows-hidden"');
    // Only the newest call of the current step is the one still running.
    expect(html.match(/◷/g)).toHaveLength(1);
    expect(html).toMatch(/◷<\/span>[\s\S]*git log -1/);
    // Nothing has come back yet, so a live row has nothing to open.
    expect(html).not.toContain("aria-expanded");
  });

  it("lists one row per kept call of a finished step, with its summary", () => {
    const html = renderToStaticMarkup(
      <ToolSteps
        steps={[{ label: "Run command", count: 2 }]}
        details={[
          [{ arguments: '{"command":"ls"}', result: "a.txt" }, { arguments: '{"command":"pwd"}' }],
        ]}
      />,
    );
    expect(html.match(/data-testid="tool-call-row"/g)).toHaveLength(2);
    expect(visibleText(html)).toContain("Run command ls");
    expect(visibleText(html)).toContain("Run command pwd");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("×2");
  });

  it("marks a failed call", () => {
    const kept = renderToStaticMarkup(
      <ToolSteps
        steps={[{ label: "Read file", count: 1 }]}
        details={[[{ arguments: '{"path":"x"}', result: "missing", failed: true }]]}
      />,
    );
    expect(kept).toContain("text-destructive");
    expect(visibleText(kept)).toContain("failed");

    const counted = renderToStaticMarkup(
      <ToolSteps steps={[{ label: "Read file", count: 1, outcomes: { failed: 1 } }]} />,
    );
    expect(counted).toContain("text-destructive");
    expect(visibleText(counted)).toContain("failed");
  });

  it("falls back to the label and count for a step whose calls were not kept", () => {
    const html = renderToStaticMarkup(
      <ToolSteps
        steps={[
          { label: "Search", count: 3 },
          { label: "Run command", count: 1 },
        ]}
        details={[null, [{ arguments: '{"command":"ls"}' }]]}
      />,
    );
    expect(visibleText(html)).toContain("Search ×3");
    expect(html.match(/data-testid="tool-call-row"/g)).toHaveLength(1);
  });

  it("opens a kept call to its input and output", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    flushSync(() =>
      root.render(
        <ToolSteps
          steps={[{ label: "Run command", count: 2 }]}
          details={[[{ arguments: '{"command":"ls"}', result: "a.txt" }, { arguments: "{}" }]]}
        />,
      ),
    );
    const rows = container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]");
    expect(rows).toHaveLength(2);
    expect(container.querySelector('[data-testid="tool-call-details"]')).toBeNull();

    flushSync(() => rows[0]?.click());
    expect(rows[0]?.getAttribute("aria-expanded")).toBe("true");
    const details = container.querySelectorAll('[data-testid="tool-call-details"]');
    expect(details).toHaveLength(1);
    expect(details[0]?.textContent).toContain("a.txt");

    flushSync(() => rows[0]?.click());
    expect(container.querySelector('[data-testid="tool-call-details"]')).toBeNull();
    root.unmount();
  });

  it("exposes the full label as the title of a truncated step", () => {
    const label = "Read apps/web/src/components/messages/ToolActivityDisclosure.tsx";
    const html = renderToStaticMarkup(<ToolSteps steps={[{ label, count: 2 }]} />);
    expect(html).toContain(`title="${label}"`);
  });

  it("lists every step", () => {
    const all = renderToStaticMarkup(<ToolSteps steps={stepsOf(9)} currentIndex={8} />);
    expect(all).not.toContain("earlier");
    for (let i = 0; i < 9; i++) expect(all).toContain(`step-${i}`);
  });

  it("shows what the bot wrote before a step above it", () => {
    const html = renderToStaticMarkup(
      <ToolSteps
        steps={[
          { label: "Read calendar", count: 1 },
          { label: "Save event", count: 1, note: "The meeting is with **Anna**." },
        ]}
      />,
    );
    expect(visibleText(html)).toBe("✓ Read calendar The meeting is with Anna . ✓ Save event");
    expect(html).toContain("<strong>Anna</strong>");
  });
});

describe("StandaloneToolActivity", () => {
  it("renders as a plain line, not a chat bubble", () => {
    const html = renderToStaticMarkup(
      <StandaloneToolActivity live={false} steps={stepsOf(2)} stepCount={2} durationMs={4000} />,
    );
    expect(html).toContain('data-testid="tool-activity-line"');
    expect(visibleText(html)).toContain("Done 2 tools 4s");
    expect(html).not.toContain("bg-muted");
    expect(html).not.toContain("rounded-[20px]");
  });

  it("is open and lists every step, live and once done", () => {
    const steps = stepsOf(9);
    for (const live of [true, false]) {
      const html = renderToStaticMarkup(
        <StandaloneToolActivity live={live} steps={steps} stepCount={9} />,
      );
      expect(html).toMatch(OPEN_TRIGGER);
      expect(html).not.toContain("earlier");
      for (let i = 0; i < 9; i++) expect(html).toContain(`step-${i}`);
    }
  });

  it("lists a finished step's kept calls", () => {
    const html = renderToStaticMarkup(
      <StandaloneToolActivity
        live={false}
        steps={[{ label: "Run command", count: 1 }]}
        stepCount={1}
        details={[[{ arguments: '{"command":"ls"}' }]]}
      />,
    );
    expect(visibleText(html)).toContain("Run command ls");
  });
});

describe("ToolOnlyNarration", () => {
  it("renders a live tools-only message as an open slim line, not a bubble", () => {
    const html = renderToStaticMarkup(
      <ToolOnlyNarration live blocks={[{ kind: "steps", steps: stepsOf(2) }]} />,
    );
    expect(html).toContain('data-testid="tool-activity-line"');
    expect(visibleText(html)).toContain("Working… 2 tools");
    expect(html).toMatch(OPEN_TRIGGER);
    expect(html).not.toContain("bg-muted");
  });

  it("keeps each card open once the run is done", () => {
    const html = renderToStaticMarkup(
      <ToolOnlyNarration
        live={false}
        blocks={[
          { kind: "steps", steps: stepsOf(3), durationMs: 12_000 },
          { kind: "steps", steps: stepsOf(1) },
        ]}
      />,
    );
    expect(html.match(/data-testid="tool-activity-line"/g)).toHaveLength(2);
    expect(visibleText(html)).toContain("Done 3 tools 12s");
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(2);
  });

  it("gives each card the kept calls of its own steps", () => {
    const first = { kind: "steps" as const, steps: stepsOf(1) };
    const second = { kind: "steps" as const, steps: [{ label: "Run command", count: 1 }] };
    const html = renderToStaticMarkup(
      <ToolOnlyNarration
        live={false}
        blocks={[first, second]}
        detailsFor={(block) =>
          block === second ? [[{ arguments: '{"command":"pwd"}' }]] : undefined
        }
      />,
    );
    expect(visibleText(html)).toContain("Run command pwd");
    expect(html.match(/data-testid="tool-call-row"/g)).toHaveLength(1);
  });
});
