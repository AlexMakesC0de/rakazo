import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fakeAgentState = vi.hoisted(() => ({
  args: {} as Record<string, unknown>,
  outcome: undefined as { result?: unknown; error?: string } | undefined,
}));

type FakeTool = {
  name: string;
  execute: (toolCallId: string, params: Record<string, unknown>) => Promise<unknown>;
};

// Calls update_plan once through the runtime's real tool dispatch, as the model would.
vi.mock("@earendil-works/pi-agent-core", () => ({
  Agent: class {
    state = { errorMessage: undefined, messages: [] };
    private readonly tools: FakeTool[];

    constructor(options: { initialState: { tools: FakeTool[] } }) {
      this.tools = options.initialState.tools;
    }

    subscribe(_listener: unknown) {}

    async prompt() {
      const plan = this.tools.find((tool) => tool.name === "update_plan");
      if (!plan) throw new Error("update_plan tool missing");
      try {
        fakeAgentState.outcome = { result: await plan.execute("call-plan-1", fakeAgentState.args) };
      } catch (error) {
        // The real agent hands a thrown error back to the model as the call's result.
        fakeAgentState.outcome = { error: (error as Error).message };
      }
    }

    async waitForIdle() {}

    abort() {}
  },
}));

vi.mock("@earendil-works/pi-ai/providers/all", () => ({
  builtinModels: () => ({
    getModel: (_provider: string, modelId: string) =>
      modelId === "plan-pi-model" ? { provider: "test", id: modelId } : undefined,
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

import { conversationTools } from "../../tools/builtin-conversation.tool-definition.js";
import { PiAgentRuntime } from "./pi-runtime.js";

const runContext = {
  operationId: "plan-pi",
  traceId: "plan-pi",
  spaceId: "space",
  userId: "user",
  signal: new AbortController().signal,
};

const runRequest = {
  botId: "bot",
  threadId: "thread",
  runId: "run",
  prompt: "go on",
  instructions: "",
  history: [],
  tools: conversationTools.filter((tool) => tool.name === "update_plan"),
  model: { provider: "test", id: "plan-pi-model" },
};

async function run(
  request: Partial<typeof runRequest> & { plan?: unknown[]; planBotIds?: string[] } = {},
) {
  const events: AgentRuntimeEvent[] = [];
  for await (const event of new PiAgentRuntime().run(
    { ...runRequest, ...request } as typeof runRequest,
    runContext,
  ))
    events.push(event);
  return events.filter((event) => event.type === "plan");
}

describe("update_plan through the Pi runtime", () => {
  beforeEach(() => {
    fakeAgentState.outcome = undefined;
  });

  it("advances the list a resumed turn passed in", async () => {
    fakeAgentState.args = { advance: true };
    const plans = await run({
      plan: [
        { content: "Read", status: "in_progress" },
        { content: "Write", status: "pending" },
      ],
    });
    expect(plans).toEqual([
      {
        type: "plan",
        steps: [
          { content: "Read", status: "completed" },
          { content: "Write", status: "in_progress" },
        ],
      },
    ]);
    expect(fakeAgentState.outcome?.error).toBeUndefined();
  });

  it("answers a list it cannot show with an error the model reads, and shows nothing", async () => {
    fakeAgentState.args = {
      items: [
        { content: "a", status: "in_progress" },
        { content: "b", status: "in_progress" },
      ],
    };
    expect(await run()).toEqual([]);
    expect(fakeAgentState.outcome?.error).toBe("A plan can have only one step in progress");
  });

  it("rejects a step waiting on a bot outside the space", async () => {
    fakeAgentState.args = {
      items: [
        {
          content: "Compare",
          status: "blocked",
          waitingOn: { kind: "bot", botId: "other" },
          reason: "r",
        },
      ],
    };
    expect(await run({ planBotIds: ["b2"] })).toEqual([]);
    expect(fakeAgentState.outcome?.error).toContain("another bot in this space");
  });
});
