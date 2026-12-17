import { z } from "zod";

export type ConnectionRecord = {
  id: string;
  tokenId: string;
  client: string;
  machine: string | null;
  startsAfter: number;
};

export const connectionSchema = z
  .object({
    id: z.uuid(),
    client: z.string(),
    machine: z.string().nullable(),
    tokenId: z.uuid().meta({ description: "The agent's token the client connected with" }),
  })
  .meta({ id: "Connection" });

type Connection = z.infer<typeof connectionSchema>;

export function toConnection({ id, client, machine, tokenId }: ConnectionRecord): Connection {
  return { id, client, machine, tokenId };
}

// Where an agent runs, in the shape of Artil Cloud's runtime: here only ever the client connected
// to it.
export const runtimeSchema = z
  .object({
    kind: z.literal("client"),
    client: z.string().describe("The connected client, like Claude Code"),
    machine: z.string().nullable(),
    listening: z
      .boolean()
      .describe("Whether the client listens now: its event stream checked in within 90 seconds"),
  })
  .meta({ id: "Runtime" });

export type Runtime = z.infer<typeof runtimeSchema>;
