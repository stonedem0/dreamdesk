import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ListView } from "../components/ListView";

// Headings without the sort arrow
const headings = () => screen.getAllByRole("columnheader").map((h) => h.textContent!.replace(/ [▲▼]$/, ""));

const ITEMS = [
  { id: "b", name: "b.txt", type: "C:\\docs", date: "2026-10-02" },
  { id: "a", name: "a.txt", type: "C:\\", date: "2026-10-01" },
];

describe("ListView", () => {
  it("has Windows' column headings by default", () => {
    render(<ListView items={ITEMS} />);
    expect(headings()).toEqual(["Name", "Size", "Type", "Date Modified"]);
  });

  it("takes other headings, and still sorts by those columns", () => {
    render(<ListView items={ITEMS} columnLabels={{ type: "Original Location", date: "Date Deleted" }} />);
    expect(headings()).toEqual(["Name", "Size", "Original Location", "Date Deleted"]);
    fireEvent.click(screen.getByText("Date Deleted"));
    expect(screen.getAllByRole("row").slice(1).map((r) => r.textContent)).toEqual([expect.stringContaining("a.txt"), expect.stringContaining("b.txt")]);
  });

  it("sorts an item by its sortName when it has one, as My Computer keeps drives in letter order", () => {
    render(<ListView items={[
      { id: "c", name: "Local Disk (C:)", sortName: "C" },
      { id: "d", name: "CD-ROM (D:)", sortName: "D" },
      { id: "a", name: "3½ Floppy (A:)", sortName: "A" },
    ]} />);
    expect(screen.getAllByRole("row").slice(1).map((r) => r.textContent)).toEqual(["3½ Floppy (A:)", "Local Disk (C:)", "CD-ROM (D:)"]);
  });

  it("shows image icons as images, data: URLs from a bundler too, and anything else as text", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const { container } = render(<ListView items={[
      { id: "1", name: "one", icon: png },
      { id: "2", name: "two", icon: "/folder.png" },
      { id: "3", name: "three", icon: "📁" },
    ]} />);
    expect([...container.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual([png, "/folder.png"]);
    expect(container.textContent).not.toContain("data:image");
    expect(container.textContent).toContain("📁");
  });
});
