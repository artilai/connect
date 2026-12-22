import { z } from "zod";

import { second } from "@artil/utils/time";

const greetingTimeout = 10 * second;

const helloSchema = z.object({
  type: z.literal("hello"),
  connection_info: z.object({ app_id: z.string() }),
});

const fileSchema = z.object({
  name: z.string().optional(),
  mimetype: z.string().optional(),
  size: z.number().optional(),
  // Slack gives none for a file it no longer shows.
  url_private_download: z.string().optional(),
});

const eventSchema = z.object({
  type: z.string(),
  subtype: z.string().optional(),
  channel: z.string().optional(),
  user: z.string().optional(),
  text: z.string().optional(),
  ts: z.string().optional(),
  thread_ts: z.string().optional(),
  files: z.array(fileSchema).optional(),
});

const envelopeSchema = z.object({
  type: z.string(),
  envelope_id: z.string().optional(),
  payload: z.unknown().optional(),
});

const payloadSchema = z.object({ event: eventSchema });

export type ApiEvent = z.infer<typeof eventSchema>;

export type ApiFile = z.infer<typeof fileSchema>;

export async function findConnectionApp(url: string) {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const socket = new WebSocket(url);

  const timer = setTimeout(
    () => reject(new Error("Slack did not greet the connection")),
    greetingTimeout,
  );

  socket.addEventListener("message", ({ data }) => {
    try {
      const hello = helloSchema.safeParse(JSON.parse(String(data))).data;

      if (hello) resolve(hello.connection_info.app_id);
    } catch (cause) {
      reject(cause);
    }
  });

  socket.addEventListener("close", () => reject(new Error("Slack closed the connection")));
  socket.addEventListener("error", () => reject(new Error("Slack could not be reached")));

  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

type ListenOptions = {
  url: string;
  heartbeat: number;
  signal: AbortSignal;
  onEvent: (event: ApiEvent) => Promise<void>;
};

// Slack waits three seconds, so each envelope is acknowledged before its event is taken.
export function listen({ url, heartbeat, signal, onEvent }: ListenOptions) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const socket = new WebSocket(url);
  let open = true;
  let heard = true;
  let taking = Promise.resolve();

  // Slack answers each ping, so a connection silent for a whole beat is dead.
  const beat = setInterval(() => {
    if (!heard) return end(new Error("Slack stopped answering"));

    heard = false;

    if (socket.readyState === WebSocket.OPEN) socket.ping();
  }, heartbeat);

  // Closing the socket ends it again, so only the first end counts.
  function end(cause?: unknown) {
    if (!open) return;

    open = false;
    clearInterval(beat);
    signal.removeEventListener("abort", stop);
    socket.close();
    void taking.then(() => (cause ? reject(cause) : resolve()));
  }

  function stop() {
    end();
  }

  function take(data: string) {
    const { type, envelope_id: envelopeId, payload } = envelopeSchema.parse(JSON.parse(data));

    if (type === "disconnect") return end();

    if (!envelopeId) return;

    socket.send(JSON.stringify({ envelope_id: envelopeId }));

    const event = type === "events_api" ? payloadSchema.safeParse(payload).data?.event : null;

    if (event) taking = taking.then(() => onEvent(event)).catch(end);
  }

  signal.addEventListener("abort", stop, { once: true });

  socket.addEventListener("pong", () => {
    heard = true;
  });

  socket.addEventListener("message", ({ data }) => {
    heard = true;

    if (!open) return;

    try {
      take(String(data));
    } catch (cause) {
      end(cause);
    }
  });

  socket.addEventListener("close", () => end(new Error("Slack closed the connection")));
  socket.addEventListener("error", () => end(new Error("Slack could not be reached")));

  if (signal.aborted) end();

  return promise;
}
