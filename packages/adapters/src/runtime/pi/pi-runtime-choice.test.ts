import type { AgentRuntimeEvent, ConnectorTool } from "@rakazo/adapter-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fakeAgentState = vi.hoisted(() => ({
  question: "Which city should I use?" as string,
  options: ["Berlin", "Seoul", "Toronto"],
  detail: undefined as string | undefined,
  recap: undefined as string | undefined,
  tools: [] as Array<{
    name: string;
    prepareArguments?: (args: unknown) => Record<string, unknown>;
    execute: (toolCallId: string, params: Record<string, unknown>) => Promise<unknown>;
  }>,
}));

vi.mock("@earendil-works/pi-agent-core", () => ({
  Agent: class {
    state = { errorMessage: undefined, messages: [] };
    private readonly tools: typeof fakeAgentState.tools;

    constructor(options: { initialState: { tools: typeof fakeAgentState.tools } }) {
      this.tools = options.initialState.tools;
      fakeAgentState.tools = this.tools;
    }

    subscribe(_listener: unknown) {}

    async prompt() {
      const askUser = this.tools.find((tool) => tool.name === "ask_user");
      if (!askUser) throw new Error("ask_user tool missing");
      // The real agent prepares the model's arguments before executing them.
      const raw = {
        question: fakeAgentState.question,
        options: fakeAgentState.options,
        ...(fakeAgentState.detail === undefined ? {} : { detail: fakeAgentState.detail }),
        ...(fakeAgentState.recap === undefined ? {} : { recap: fakeAgentState.recap }),
      };
      const args = askUser.prepareArguments?.(raw) ?? raw;
      await askUser.execute("call-choice-1", args);
    }

    async waitForIdle() {}

    abort() {}
  },
}));

vi.mock("@earendil-works/pi-ai/providers/all", () => ({
  builtinModels: () => ({
    getModel: (_provider: string, modelId: string) =>
      modelId === "choice-pi-model" ? { provider: "test", id: modelId } : undefined,
    streamSimple: () => {
      throw new Error("the fake agent must not call a provider");
    },
  }),
}));

vi.mock("./models/pi-local-provider.js", () => ({
  registerLocalProvider: (models: unknown) => models,
}));

vi.mock("./models/pi-openai-compatible-provider.js", () => ({
  OPENAI_COMPATIBLE_PROVIDER_ID: "openai-compatible",
  registerOpenAiCompatibleCatalog: (models: unknown) => models,
  registerOpenAiCompatibleRuntime: (models: unknown) => models,
}));

import { PiAgentRuntime } from "./pi-runtime.js";

const choiceTool: ConnectorTool = {
  name: "ask_user",
  description: "Ask a short multiple-choice question",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string" },
      options: { type: "array", items: { type: "string" } },
    },
    required: ["question", "options"],
  },
};

const runContext = {
  operationId: "choice-pi",
  traceId: "choice-pi",
  spaceId: "space",
  userId: "user",
  signal: new AbortController().signal,
};

const runRequest = {
  botId: "bot",
  threadId: "thread",
  runId: "run",
  prompt: "ask me which city to use",
  instructions: "Use ask_user for a short list of options.",
  history: [],
  tools: [choiceTool],
  model: { provider: "test", id: "choice-pi-model" },
};

describe("Pi choice asks", () => {
  beforeEach(() => {
    fakeAgentState.tools = [];
    fakeAgentState.options = ["Berlin", "Seoul", "Toronto"];
    fakeAgentState.detail = undefined;
    fakeAgentState.recap = undefined;
    fakeAgentState.question = "Which city should I use?";
  });

  it("emits a tappable ask and stops without a finished-work fallback", async () => {
    const runtime = new PiAgentRuntime();
    const events: AgentRuntimeEvent[] = [];

    for await (const event of runtime.run(runRequest, runContext)) events.push(event);

    expect(events).toContainEqual({
      type: "ask",
      text: "Which city should I use?",
      actions: [
        { id: "choice-1", label: "Berlin" },
        { id: "choice-2", label: "Seoul" },
        { id: "choice-3", label: "Toronto" },
      ],
    });
    expect(
      events.some((event) => event.type === "text" && event.text.includes("I finished the work.")),
    ).toBe(false);
  });

  it("carries the content the user is deciding on as the ask's detail", async () => {
    fakeAgentState.detail = "To: person@example.test\nSubject: Hello\n\nThe draft body.";
    const runtime = new PiAgentRuntime();
    const events: AgentRuntimeEvent[] = [];

    for await (const event of runtime.run(runRequest, runContext)) events.push(event);

    expect(events).toContainEqual({
      type: "ask",
      text: "Which city should I use?",
      detail: "To: person@example.test\nSubject: Hello\n\nThe draft body.",
      actions: [
        { id: "choice-1", label: "Berlin" },
        { id: "choice-2", label: "Seoul" },
        { id: "choice-3", label: "Toronto" },
      ],
    });
  });

  it("carries the recap above the question on the ask", async () => {
    fakeAgentState.recap = "The repo is cloned. Nothing is committed yet.";
    const runtime = new PiAgentRuntime();
    const events: AgentRuntimeEvent[] = [];

    for await (const event of runtime.run(runRequest, runContext)) events.push(event);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "ask",
        recap: "The repo is cloned. Nothing is committed yet.",
      }),
    );
  });

  it("redacts a run secret in the recap before any copy of the arguments is kept", async () => {
    fakeAgentState.recap = "Signed in with fake-secret-value.";
    const runtime = new PiAgentRuntime();
    const events: AgentRuntimeEvent[] = [];

    for await (const event of runtime.run(
      { ...runRequest, secrets: ["fake-secret-value"] },
      runContext,
    ))
      events.push(event);

    expect(events).toContainEqual(
      expect.objectContaining({ type: "ask", recap: "Signed in with [redacted]." }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool",
        name: "ask_user",
        args: expect.objectContaining({ recap: "Signed in with [redacted]." }),
      }),
    );
    expect(JSON.stringify(events)).not.toContain("fake-secret-value");
  });

  it("rejects a blank question instead of posting a card nobody can answer", async () => {
    fakeAgentState.question = " ";
    fakeAgentState.options = ["ok", "ok2"];
    const runtime = new PiAgentRuntime();
    const events: AgentRuntimeEvent[] = [];

    await expect(async () => {
      for await (const event of runtime.run(runRequest, runContext)) events.push(event);
    }).rejects.toThrow("reply exactly NO_RESPONSE instead");
    expect(events.some((event) => event.type === "ask")).toBe(false);
  });

  it("rejects schema filler instead of pausing the run on it", async () => {
    fakeAgentState.question = "placeholder";
    fakeAgentState.options = ["x", "y"];
    const runtime = new PiAgentRuntime();
    const events: AgentRuntimeEvent[] = [];

    await expect(async () => {
      for await (const event of runtime.run(runRequest, runContext)) events.push(event);
    }).rejects.toThrow("ask_user needs the actual question and choices");
    expect(events.some((event) => event.type === "ask")).toBe(false);
  });

  it("rejects an empty choice set before emitting an ask", async () => {
    fakeAgentState.options = [];
    const runtime = new PiAgentRuntime();
    const events: AgentRuntimeEvent[] = [];

    await expect(async () => {
      for await (const event of runtime.run(runRequest, runContext)) events.push(event);
    }).rejects.toThrow("ask_user requires two to four unique, non-empty options");
    expect(events.some((event) => event.type === "ask")).toBe(false);
  });
});
