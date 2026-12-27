// The test DOM has no layout: every element is at 0,0. This gives each one a
// place of its own, further down the more elements come before it.
import { vi } from "vitest";

export function fakeLayout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return new DOMRect(0, Array.from(document.querySelectorAll("*")).indexOf(this) * 10, 100, 10);
  });
}
