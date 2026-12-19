import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DriveProperties, formatBytes } from "../components/DriveProperties";

describe("formatBytes", () => {
  it("counts small sizes in bytes and larger ones to three figures, as Windows 98 did", () => {
    expect(formatBytes(0)).toBe("0 bytes");
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(1023)).toBe("1,023 bytes");
    expect(formatBytes(1536)).toBe("1.50KB");
    expect(formatBytes(512 * 1024 * 1024)).toBe("512MB");
    expect(formatBytes(10 * 1024 ** 3)).toBe("10.0GB");
    expect(formatBytes(6.42 * 1024 ** 3)).toBe("6.42GB");
  });

  it("goes up a unit rather than showing four figures", () => {
    expect(formatBytes(1023.9 * 1024)).toBe("1.00MB");
  });
});

describe("DriveProperties", () => {
  const drive = { letter: "C", label: "DREAMDESK", type: "Local Disk", used: 1024 ** 3, free: 3 * 1024 ** 3, capacity: 4 * 1024 ** 3 };

  it("shows the label, the type and the space, in bytes and short", () => {
    render(<DriveProperties {...drive} />);
    expect(screen.getByText("DREAMDESK")).toBeTruthy();
    expect(screen.getByText("Local Disk")).toBeTruthy();
    const row = (name: string) => screen.getByText(name).closest("tr")!.textContent;
    expect(row("Used space:")).toBe("Used space:1,073,741,824 bytes1.00GB");
    expect(row("Free space:")).toBe("Free space:3,221,225,472 bytes3.00GB");
    expect(row("Capacity:")).toBe("Capacity:4,294,967,296 bytes4.00GB");
    expect(screen.getByText("Drive C")).toBeTruthy();
  });

  it("draws the pie with what it shows", () => {
    render(<DriveProperties {...drive} />);
    expect(screen.getByRole("img", { name: "Drive C: 25% used, 75% free" })).toBeTruthy();
  });

  it("draws a pie for an empty drive and a full one", () => {
    const { rerender } = render(<DriveProperties {...drive} used={0} free={drive.capacity} />);
    expect(screen.getByRole("img", { name: "Drive C: 0% used, 100% free" })).toBeTruthy();
    rerender(<DriveProperties {...drive} used={drive.capacity} free={0} />);
    expect(screen.getByRole("img", { name: "Drive C: 100% used, 0% free" })).toBeTruthy();
    expect(document.querySelector("path[d*='NaN']")).toBeNull();
  });

  it("takes an icon for the drive", () => {
    render(<DriveProperties {...drive} icon="/drive.png" />);
    expect(document.querySelector("img[src='/drive.png']")).toBeTruthy();
  });

  it("shows the label as text, or as a box to type a new one in", () => {
    const { rerender } = render(<DriveProperties {...drive} label="DATA" />);
    expect(screen.queryByRole("textbox")).toBeNull();
    const typed: string[] = [];
    rerender(<DriveProperties {...drive} label="DATA" onLabelChange={(l) => typed.push(l)} />);
    const box = screen.getByRole("textbox", { name: "Label" }) as HTMLInputElement;
    expect(box.value).toBe("DATA");
    expect(box.maxLength).toBe(11);
    fireEvent.change(box, { target: { value: "games" } });
    expect(typed).toEqual(["games"]);
  });
});
