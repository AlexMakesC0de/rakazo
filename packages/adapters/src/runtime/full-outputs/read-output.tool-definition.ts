import type { ConnectorTool } from "@rakazo/adapter-kit";

export const READ_OUTPUT = "read_output";

/** Answered inside the runtime from the run's own full outputs (see read-output.ts). */
export const readOutputTool: ConnectorTool = {
  name: READ_OUTPUT,
  description: "Read a cut tool result by its out_ id: a line range, or the lines containing find.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string" },
      from: { type: "integer", minimum: 1 },
      to: { type: "integer", minimum: 1 },
      find: { type: "string", maxLength: 200, description: "Text to find, ignoring case" },
      context: {
        type: "integer",
        minimum: 0,
        maximum: 10,
        description: "Lines around each match; default 3",
      },
    },
    required: ["id"],
  },
  readOnly: true,
};
