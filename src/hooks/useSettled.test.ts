// @vitest-environment happy-dom
// When a click on an answer is too close to a change to trust.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeLayout } from "@/test-utils/layout";
import { SETTLE_MS, useSettled } from "./useSettled";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let settled: () => boolean;
let resized: () => void;

function Box({ above = 0, below = 0, what = "a", open = true }: { above?: number; below?: number; what?: string; open?: boolean }) {
  const { ref, settled: now } = useSettled(what);
  settled = now;
  if (!open) return null;
  const lines = (n: number) => Array.from({ length: n }, (_, i) => createElement("p", { key: i }));
  return createElement("div", { ref }, ...lines(above), createElement("button", { "data-answers": true }), ...lines(below));
}
const show = (props: Parameters<typeof Box>[0]) => act(async () => root.render(createElement(Box, props)));

beforeEach(() => {
  vi.useFakeTimers({ now: 10_000 });
  fakeLayout();
  vi.stubGlobal("ResizeObserver", class { constructor(f: () => void) { resized = f; } observe() {} disconnect() {} });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("trusts a click only once what it answers has stood still for a while", async () => {
  const changes = async (props: Parameters<typeof Box>[0], why: string) => {
    await show(props);
    expect(settled(), why).toBe(false);
    vi.advanceTimersByTime(SETTLE_MS - 1);
    await show(props);
    expect(settled(), "drawn again as it was").toBe(false);
    vi.advanceTimersByTime(1);
    expect(settled()).toBe(true);
  };
  await changes({}, "it only just appeared");
  await changes({ above: 1 }, "something pushed it down");
  await changes({}, "and it went up again");
  await changes({ what: "b" }, "it asks something else in the same place");
  await show({ what: "b", below: 3 });
  expect(settled(), "what is under it moves nothing").toBe(true);
  await show({ what: "b", open: false });
  await changes({ what: "b" }, "it was away");
});

it("does not take the person's own scrolling for a move", async () => {
  await show({ above: 3 });
  vi.advanceTimersByTime(SETTLE_MS);
  const box = document.querySelector("div > div")!;
  box.scrollTop = 20;
  box.dispatchEvent(new Event("scroll"));
  await show({ above: 3, below: 1 });
  expect(settled()).toBe(true);
  // What moves them without a draw of their own does count.
  resized();
  expect(settled(), "nothing moved").toBe(true);
  box.scrollTop = 0;
  resized();
  expect(settled()).toBe(false);
});
