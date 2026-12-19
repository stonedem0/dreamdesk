import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TreeView } from "../components/TreeView";

const nodes = [{ id: "pc", label: "My Computer", children: [{ id: "c", label: "c:" }, { id: "d", label: "d:" }] }];

describe("TreeView", () => {
  it("says which node was right-clicked, in place of the browser's menu", () => {
    const onNodeContextMenu = vi.fn();
    const onSelect = vi.fn();
    render(<TreeView nodes={nodes} defaultExpanded={["pc"]} onSelect={onSelect} onNodeContextMenu={onNodeContextMenu} />);
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 7 });
    screen.getByText("d:").dispatchEvent(event);
    expect(onNodeContextMenu).toHaveBeenCalledWith("d", expect.objectContaining({ clientX: 5, clientY: 7 }));
    expect(event.defaultPrevented).toBe(true);
    // A right-click doesn't open the node
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("leaves the browser's menu alone without a handler", () => {
    render(<TreeView nodes={nodes} defaultExpanded={["pc"]} />);
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    screen.getByText("c:").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("still selects and opens nodes", () => {
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    render(<TreeView nodes={nodes} defaultExpanded={["pc"]} onSelect={onSelect} onOpen={onOpen} />);
    fireEvent.click(screen.getByText("c:"));
    fireEvent.doubleClick(screen.getByText("c:"));
    expect(onSelect).toHaveBeenCalledWith("c");
    expect(onOpen).toHaveBeenCalledWith("c");
  });
});
