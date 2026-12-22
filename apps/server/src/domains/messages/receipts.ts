import { errorMessage } from "@artil/errors";

import type { AddressesService } from "../addresses/service";
import type { ChannelsService } from "../channels/service";
import type { MessageRow } from "./schema";

type CreateReceiptsOptions = {
  addresses: AddressesService;
  channels: ChannelsService;
  log: (line: string) => void;
};

type SendReceiptOptions = { receipt: "read" | "answered"; message: MessageRow };

export function createReceipts({ addresses, channels, log }: CreateReceiptsOptions) {
  const inFlight = new Map<string, Promise<void>>();

  async function showReceipt({ receipt, message }: SendReceiptOptions) {
    const channel = channels.find(message.channel);
    const id = message.externalId;

    if (!channel || message.status !== "received" || !id) return;

    try {
      const options = { id, token: addresses.findById(message.addressId)?.token ?? null };

      await (receipt === "read" ? channel.markRead?.(options) : channel.markAnswered?.(options));
    } catch (cause) {
      log(
        `${channel.name} did not show ${message.counterpart} that the agent ${receipt} their message: ${errorMessage(cause, String(cause))}`,
      );
    }
  }

  // Each receipt waits for the one before it on the same message, so a slow read cannot land after
  // the answer.
  function send(options: SendReceiptOptions) {
    const { id } = options.message;

    const shown = (inFlight.get(id) ?? Promise.resolve())
      .then(() => showReceipt(options))
      .finally(() => {
        if (inFlight.get(id) === shown) inFlight.delete(id);
      });

    inFlight.set(id, shown);
  }

  return { send };
}

export type Receipts = ReturnType<typeof createReceipts>;
