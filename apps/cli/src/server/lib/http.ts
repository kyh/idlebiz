import type { Server } from "node:http";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import type { JsonValue } from "@repo/domain/json";
import { listening } from "./listening.ts";

/** A non-2xx answer, with the status so a caller can tell "revoked" from "down". */
export class HttpError extends Error {
  readonly status: number;
  /** The body it came with, when that was JSON: most APIs say why there. */
  readonly answer: JsonValue | null;
  readonly headers: Headers;

  constructor(status: number, url: string, headers: Headers, answer: JsonValue | null = null) {
    super(`${url} -> ${status}`);
    this.name = "HttpError";
    this.status = status;
    this.headers = headers;
    this.answer = answer;
  }

  /** 401/403: the credential was turned away, as opposed to the service being down. */
  get refused() {
    return this.status === 401 || this.status === 403;
  }
}

const failure = async (res: Response, url: string) => {
  try {
    return new HttpError(
      res.status,
      url,
      res.headers,
      parseJson(await res.text()),
    ) satisfies HttpError;
  } catch {
    return new HttpError(res.status, url, res.headers) satisfies HttpError;
  }
};

/** `fetch` that throws HttpError on any non-2xx status. */
export const fetchOk = async (url: string, init: RequestInit) => {
  const res = await fetch(url, init);

  if (!res.ok) {
    throw await failure(res, url);
  }

  return res;
};

/** Bind `what`'s server to an ephemeral loopback port and return the port. */
export const listenLoopback = async (server: Server, what: string) => {
  await listening(server, what, () => {
    server.listen(0, "127.0.0.1");
  });
  const address = z.object({ port: z.number() }).safeParse(server.address());

  if (!address.success) {
    server.close();
    throw new Error("loopback server failed to bind");
  }

  return address.data.port;
};
