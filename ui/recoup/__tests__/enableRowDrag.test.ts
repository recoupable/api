import { expect, it, vi } from "vitest";
import { enableRowDrag } from "../enableRowDrag";

function mouseRow() {
  const row = Object.assign(new EventTarget(), {
    scrollLeft: 100,
    setPointerCapture: vi.fn(),
    classList: { add: vi.fn(), remove: vi.fn() },
  });
  const mouse = (type: string, clientX: number) =>
    row.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        pointerType: "mouse",
        button: 0,
        buttons: 1,
        pointerId: 1,
        clientX,
      }),
    );
  return { row: row as unknown as HTMLElement, mouse };
}

it("continues dragging from the actual scroll position after recycling a card", () => {
  const { row, mouse } = mouseRow();
  enableRowDrag(row, () => {
    if (row.scrollLeft >= 150) row.scrollLeft -= 100;
  });
  mouse("pointerdown", 120);
  mouse("pointermove", 60);
  expect(row.scrollLeft).toBe(60);
  mouse("pointermove", 40);
  expect(row.scrollLeft).toBe(80);
  mouse("pointerup", 40);
  expect(mouse("click", 40)).toBe(false);
  expect(mouse("click", 40)).toBe(true);
});

it("permits a click after small pointer movements", () => {
  const { row, mouse } = mouseRow();
  const recycle = vi.fn();
  enableRowDrag(row, recycle);
  mouse("pointerdown", 100);
  expect(row.setPointerCapture).toHaveBeenCalledWith(1);
  expect(row.classList.add).not.toHaveBeenCalled();
  mouse("pointermove", 98);
  mouse("pointerup", 98);
  expect(mouse("click", 98)).toBe(true);
  expect(recycle).not.toHaveBeenCalled();
  expect(row.scrollLeft).toBe(100);
});
