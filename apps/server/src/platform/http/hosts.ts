import { createMiddleware } from "hono/factory";

import { AppError } from "@artil/errors";

const loopbackNames = new Set(["localhost", "127.0.0.1", "[::1]"]);

type CreateHostsOptions = {
  publicUrl?: string;
};

// A browser can resolve any site's name to this machine, so the server answers only at its own.
export function createHosts({ publicUrl }: CreateHostsOptions) {
  const parsedPublicUrl = publicUrl ? new URL(publicUrl) : undefined;

  function requestOrigin(request: Request) {
    const host = request.headers.get("host") ?? "";

    if (parsedPublicUrl?.host === host) return parsedPublicUrl.origin;

    const requestedHost = URL.parse(`http://${host}`);

    if (!requestedHost || !loopbackNames.has(requestedHost.hostname)) {
      throw new AppError({
        code: "forbidden",
        message: "This server does not answer at this address",
      });
    }

    return `http://${host}`;
  }

  return {
    requestOrigin,

    check: createMiddleware(async (c, next) => {
      requestOrigin(c.req.raw);
      await next();
    }),
  };
}

export type Hosts = ReturnType<typeof createHosts>;
