import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LocalTakeClient,
  localTakeEndpoint,
} from "../../apps/studio/src/features/playout/local-take-client";

const action = { kind: "position", preparationId: "p", digest: "hash" };
const receipt = {
  ticket: "x".repeat(43),
  commandId: "command-1",
  validForMs: 750,
};
afterEach(() => vi.useRealTimers());
function setup() {
  const calls: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    const path = String(url).split("/").at(-1) ?? "";
    calls.push(path);
    return Response.json(
      path === "arm" ? receipt : { ...receipt, cancelled: true },
    );
  });
  const client = new LocalTakeClient("http://127.0.0.1:4617", fetcher);
  const prepare = (key = "basis") =>
    client.prepare(
      key,
      action,
      4,
      () => ({ command: action }),
      async () => "operator-token",
      () => true,
    );
  return { client, calls, fetcher, prepare };
}
describe("Studio local TAKE lifecycle", () => {
  it("keeps the duplicate guard synchronous but publishes UI only after transport", async () => {
    const { client, prepare, fetcher } = setup();
    await prepare();
    let finish!: (value: Response) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const notified = vi.fn();
    const unsubscribe = client.subscribe(notified);
    const sent = client.trigger("basis", action);
    expect(finish).toBeTypeOf("function");
    expect(client.held?.phase).toBe("triggering");
    expect(client.matches("basis", action)).toBe(false);
    expect(notified).not.toHaveBeenCalled();
    await expect(client.trigger("basis", action)).rejects.toThrow();
    finish(Response.json(receipt));
    await sent;
    expect(notified).toHaveBeenCalledOnce();
    unsubscribe();
    client.settled(receipt.commandId);
  });
  it("never pairs with an arbitrary network URL or token-bearing URL", () => {
    expect(localTakeEndpoint("http://127.0.0.1:4617/")).toBe(
      "http://127.0.0.1:4617",
    );
    for (const url of [
      "https://evil.example",
      "http://192.168.1.2",
      "http://a:b@127.0.0.1",
      "http://127.0.0.1/path",
      "http://127.0.0.1/?key=x",
    ])
      expect(localTakeEndpoint(url)).toBeNull();
  });
  it("renews before TAKE, sends only trigger on TAKE, and stops renewal afterwards", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { client, calls, prepare } = setup();
    await prepare();
    await vi.advanceTimersByTimeAsync(900);
    expect(calls.filter((x) => x === "renew").length).toBeGreaterThan(3);
    expect(client.owns("command-1")).toBe(true);
    expect(client.held?.baseSequence).toBe(4);
    const before = calls.length;
    await client.trigger("basis", action);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.slice(before)).toEqual(["trigger"]);
    expect(client.owns("command-1")).toBe(false);
    client.settled("command-1");
    expect(client.held).toBeNull();
  });
  it("cancels an in-flight arm after selection changes and does not leave a renewing ticket", async () => {
    const { client, calls, fetcher, prepare } = setup();
    let finish!: (value: Response) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = prepare();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const cancel = client.cancel();
    finish(Response.json(receipt));
    await Promise.all([pending, cancel]);
    expect(calls).toEqual(["cancel"]);
    expect(client.held).toBeNull();
  });
  it("retries a lost trigger response using only the same ticket and never arms again", async () => {
    const { client, calls, fetcher, prepare } = setup();
    await prepare();
    fetcher.mockRejectedValueOnce(new TypeError("lost reply"));
    await expect(client.trigger("basis", action)).rejects.toThrow();
    expect(client.held?.phase).toBe("uncertain");
    await expect(client.cancel()).rejects.toThrow("local_take_uncertain");
    await client.retry();
    expect(calls).toEqual(["arm", "trigger"]);
    const requests = fetcher.mock.calls.filter(([url]) =>
      String(url).endsWith("/trigger"),
    );
    expect(requests).toHaveLength(2);
    expect(requests[0]?.[1]?.headers).toEqual(requests[1]?.[1]?.headers);
    await client.cancel();
  });
  it("blocks local TAKE immediately when renewal fails and retains uncertain cancellation", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { client, fetcher, prepare } = setup();
    await prepare();
    fetcher.mockRejectedValue(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(200);
    expect(client.owns("command-1")).toBe(false);
    expect(client.matches("basis", action)).toBe(false);
    expect(client.held?.phase).toBe("cancelling");
    await expect(client.trigger("basis", action)).rejects.toThrow();
  });
});
