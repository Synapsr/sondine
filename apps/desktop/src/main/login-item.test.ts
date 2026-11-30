import { describe, expect, it, vi } from "vitest";
import { loginItems } from "./login-item";

describe("login items", () => {
  it("writes the Mac's list in the published app", () => {
    const write = vi.fn();
    const items = loginItems({ isPackaged: true, read: () => true, write });
    items.set(false);
    expect(write).toHaveBeenCalledWith(false);
    expect(items.get()).toBe(true);
  });

  it("never touches it unpackaged (dev, the flow lab), remembering the switch instead", () => {
    const read = vi.fn(() => true);
    const write = vi.fn();
    const items = loginItems({ isPackaged: false, read, write });
    expect(items.get()).toBe(false);
    items.set(true);
    expect(items.get()).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});
