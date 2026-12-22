import { createHmac, timingSafeEqual } from "node:crypto";

import { minute, second } from "@artil/utils/time";

const fileLinkLifetime = 15 * minute;

type Signed = { fileId: string; expiresAt: number; signature: string };

type CreateFileLinksOptions = { secret: string; apiUrl: string; now?: () => number };

type LinkOptions = {
  fileId: string;
  until?: number;
};

export function createFileLinks({ secret, apiUrl, now = Date.now }: CreateFileLinksOptions) {
  function signature(fileId: string, expiresAt: number) {
    return createHmac("sha256", secret).update(`${fileId}.${expiresAt}`).digest("base64url");
  }

  return {
    link({ fileId, until = now() + fileLinkLifetime }: LinkOptions) {
      const expiresAt = Math.floor(until / second);

      return `${apiUrl}/files/${fileId}?exp=${expiresAt}&sig=${signature(fileId, expiresAt)}`;
    },

    verify({ fileId, expiresAt, signature: given }: Signed) {
      if (expiresAt * second < now()) return false;

      const expected = Buffer.from(signature(fileId, expiresAt));
      const actual = Buffer.from(given);

      return expected.length === actual.length && timingSafeEqual(expected, actual);
    },
  };
}
