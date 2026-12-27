// The test DOM has no layout: every element is at 0,0. This gives each one a
// place of its own, further down the more elements come before it,
// and up by what the boxes around it are scrolled.
import { vi } from "vitest";

export function fakeLayout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    let top = Array.from(document.querySelectorAll("*")).indexOf(this) * 10;
    for (let el = this.parentElement; el; el = el.parentElement) top -= el.scrollTop;
    return new DOMRect(0, top, 100, 10);
  });
}
