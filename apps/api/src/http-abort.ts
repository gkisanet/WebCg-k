import type { FastifyReply } from "fastify";

/** End HTTP work on disconnect. A lost response after
 * commit still requires recovery with the original key. */
export async function withHttpAbort<T>(
  reply: FastifyReply,
  work: (signal: AbortSignal) => Promise<T>,
) {
  const controller = new AbortController();
  const close = () => controller.abort();
  reply.raw.once("close", close);
  try {
    return await work(controller.signal);
  } finally {
    reply.raw.off("close", close);
  }
}
