import type { Channel, ChannelEvent } from "@artil/channels/contract";
import { errorMessage } from "@artil/errors";
import { abortableSleep, minute, second } from "@artil/utils/time";

import type { ConnectedAddress } from "../addresses/schema";
import type { AddressesService } from "../addresses/service";
import type { Receive } from "../messages/service";
import type { ChannelKind } from "./schema";

type ReceiveEventsOptions = { receive: Receive; channel: ChannelKind; events: ChannelEvent[] };

export async function receiveEvents({ receive, channel, events }: ReceiveEventsOptions) {
  for (const event of events) {
    if (event.type === "message.received") await receive({ channel, message: event.message });
  }
}

const firstRetryDelay = second;

const longestRetryDelay = minute;

type CreateReceiversOptions = {
  channel: Channel;
  webhookUrl?: string;
  webhookSecret: string;
  addresses: AddressesService;
  receive: Receive;
  log: (line: string) => void;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
};

type RunningReceiver = { token: string; controller: AbortController };

export function createReceivers({
  channel,
  webhookUrl,
  webhookSecret,
  addresses,
  receive,
  log,
  sleep = abortableSleep,
}: CreateReceiversOptions) {
  const runningReceivers = new Map<string, RunningReceiver>();

  async function run({ value, token }: ConnectedAddress, signal: AbortSignal) {
    let retryDelay = firstRetryDelay;

    while (!signal.aborted) {
      const startedAt = Date.now();

      try {
        await channel.start({
          token,
          webhookUrl,
          webhookSecret,
          signal,
          receive: (events) => receiveEvents({ receive, channel: channel.kind, events }),
        });

        return;
      } catch (cause) {
        if (signal.aborted) return;

        log(`${value} on ${channel.kind}: ${errorMessage(cause, String(cause))}`);

        if (Date.now() - startedAt > longestRetryDelay) retryDelay = firstRetryDelay;

        await sleep(retryDelay, signal);
        retryDelay = Math.min(retryDelay * 2, longestRetryDelay);
      }
    }
  }

  function startReceiver(address: ConnectedAddress) {
    const controller = new AbortController();

    runningReceivers.set(address.id, { token: address.token, controller });
    void run(address, controller.signal);
  }

  return {
    sync() {
      const connectedAddresses = addresses.listConnected(channel.kind);

      for (const [id, { token, controller }] of runningReceivers) {
        const stillConnected = connectedAddresses.some(
          (address) => address.id === id && address.token === token,
        );

        if (!stillConnected) {
          controller.abort();
          runningReceivers.delete(id);
        }
      }

      for (const address of connectedAddresses) {
        if (!runningReceivers.has(address.id)) startReceiver(address);
      }
    },

    stop() {
      for (const { controller } of runningReceivers.values()) controller.abort();

      runningReceivers.clear();
    },
  };
}
