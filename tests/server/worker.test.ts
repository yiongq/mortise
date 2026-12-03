import { expect, test, vi } from "vitest";
import { startWorkerLoops } from "../../packages/server/src/worker.js";

test("02 验收 13: 两循环独立串行，错误后等待并恢复，停后无新轮", async () => {
  vi.useFakeTimers();
  try {
    let release!: () => void;
    const delivery = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const anchor = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("secret body"))
      .mockResolvedValue(undefined);
    const failed: string[] = [];
    const worker = startWorkerLoops({
      delivery,
      anchor,
      deliveryIntervalMs: 10,
      anchorIntervalMs: 10,
      onFailure: (loop) => failed.push(loop),
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(anchor).toHaveBeenCalledTimes(1);
    expect(failed).toEqual(["anchor"]);
    await vi.advanceTimersByTimeAsync(9);
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(anchor).toHaveBeenCalledTimes(2);
    const stopping = worker.stop();
    release();
    await stopping;
    await vi.advanceTimersByTimeAsync(100);
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(anchor).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("02 验收 13: 投递和锚定各按自己的间隔调度", async () => {
  vi.useFakeTimers();
  try {
    const delivery = vi.fn(async () => undefined);
    const anchor = vi.fn(async () => undefined);
    const worker = startWorkerLoops({
      delivery,
      anchor,
      deliveryIntervalMs: 5,
      anchorIntervalMs: 17,
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(anchor).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5);
    expect(delivery).toHaveBeenCalledTimes(2);
    expect(anchor).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(11);
    expect(anchor).toHaveBeenCalledTimes(2);
    await worker.stop();
  } finally {
    vi.useRealTimers();
  }
});
