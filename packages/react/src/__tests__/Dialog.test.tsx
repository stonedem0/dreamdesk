import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { act } from "react";
import { DialogProvider, useDialog } from "../components/Dialog";

function AlertButton({ onDone }: { onDone?: () => void } = {}) {
  const dialog = useDialog();
  return <button onClick={() => dialog.alert("Something happened").then(onDone)}>alert</button>;
}

function ConfirmButton({ onResult }: { onResult: (v: boolean) => void }) {
  const dialog = useDialog();
  return <button onClick={() => dialog.confirm("Are you sure?").then(onResult)}>confirm</button>;
}

function PromptButton({ onResult }: { onResult: (v: string | null) => void }) {
  const dialog = useDialog();
  return <button onClick={() => dialog.prompt("Enter name:", { defaultValue: "world" }).then(onResult)}>prompt</button>;
}

function wrap(ui: React.ReactNode) {
  return render(<DialogProvider>{ui}</DialogProvider>);
}

describe("DialogProvider — alert", () => {
  it("renders the alert message", async () => {
    wrap(<AlertButton />);
    await act(async () => { fireEvent.click(screen.getByText("alert")); });
    expect(screen.getByText("Something happened")).toBeInTheDocument();
  });

  it("resolves when OK is clicked", async () => {
    let resolved = false;
    wrap(<AlertButton onDone={() => { resolved = true; }} />);
    await act(async () => { fireEvent.click(screen.getByText("alert")); });
    await act(async () => { fireEvent.click(screen.getByText("OK")); });
    expect(resolved).toBe(true);
  });
});

describe("DialogProvider — confirm", () => {
  it("shows the message", async () => {
    wrap(<ConfirmButton onResult={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByText("confirm")); });
    expect(screen.getByText("Are you sure?")).toBeInTheDocument();
  });

  it("resolves true when OK is clicked", async () => {
    let result: boolean | null = null;
    wrap(<ConfirmButton onResult={(v) => { result = v; }} />);
    await act(async () => { fireEvent.click(screen.getByText("confirm")); });
    await act(async () => { fireEvent.click(screen.getByText("OK")); });
    expect(result).toBe(true);
  });

  it("resolves false when Cancel is clicked", async () => {
    let result: boolean | null = null;
    wrap(<ConfirmButton onResult={(v) => { result = v; }} />);
    await act(async () => { fireEvent.click(screen.getByText("confirm")); });
    await act(async () => { fireEvent.click(screen.getByText("Cancel")); });
    expect(result).toBe(false);
  });
});

describe("DialogProvider — prompt", () => {
  it("pre-fills defaultValue", async () => {
    wrap(<PromptButton onResult={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByText("prompt")); });
    expect(screen.getByRole("textbox")).toHaveValue("world");
  });

  it("resolves with input value when OK is clicked", async () => {
    let result: string | null = null;
    wrap(<PromptButton onResult={(v) => { result = v; }} />);
    await act(async () => { fireEvent.click(screen.getByText("prompt")); });
    await act(async () => { fireEvent.change(screen.getByRole("textbox"), { target: { value: "Claude" } }); });
    await act(async () => { fireEvent.click(screen.getByText("OK")); });
    expect(result).toBe("Claude");
  });

  it("resolves null when Cancel is clicked", async () => {
    let result: string | null = "initial";
    wrap(<PromptButton onResult={(v) => { result = v; }} />);
    await act(async () => { fireEvent.click(screen.getByText("prompt")); });
    await act(async () => { fireEvent.click(screen.getByText("Cancel")); });
    expect(result).toBeNull();
  });

  it("resolves with input value on Enter key", async () => {
    let result: string | null = null;
    wrap(<PromptButton onResult={(v) => { result = v; }} />);
    await act(async () => { fireEvent.click(screen.getByText("prompt")); });
    await act(async () => { fireEvent.change(screen.getByRole("textbox"), { target: { value: "Enter me" } }); });
    await act(async () => { fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" }); });
    expect(result).toBe("Enter me");
  });
});

function ChooseButton({ onResult }: { onResult: (v: "save" | "discard" | null) => void }) {
  const dialog = useDialog();
  return (
    <button onClick={() => dialog.choose("Save changes?", {
      choices: [
        { label: "Save", value: "save", primary: true },
        { label: "Don't Save", value: "discard" },
      ],
    }).then(onResult)}>choose</button>
  );
}

describe("DialogProvider — choose", () => {
  it("resolves to the value of the clicked choice", async () => {
    let result: string | null | undefined;
    wrap(<ChooseButton onResult={(v) => { result = v; }} />);
    await act(async () => { fireEvent.click(screen.getByText("choose")); });
    expect(screen.getByText("Save changes?")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByText("Don't Save")); });
    expect(result).toBe("discard");
  });

  it("resolves to null when dismissed with Escape", async () => {
    let result: string | null | undefined;
    wrap(<ChooseButton onResult={(v) => { result = v; }} />);
    await act(async () => { fireEvent.click(screen.getByText("choose")); });
    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
    expect(result).toBeNull();
  });
});

describe("DialogProvider — message boxes, as Windows drew them", () => {
  function Ask({ onResult }: { onResult: (v: boolean) => void }) {
    const dialog = useDialog();
    return (
      <button onClick={() => dialog.confirm("a:\\ is not accessible.", {
        title: "Drive A:", icon: "error", detail: "The device is not ready.", ok: "Retry", cancel: "Cancel",
      }).then(onResult)}>ask</button>
    );
  }

  it("shows the icon, a bold headline and its detail", async () => {
    wrap(<Ask onResult={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByText("ask")); });
    expect(document.querySelector(".dd-dialog-icon--error")).toBeInTheDocument();
    expect(screen.getByText("a:\\ is not accessible.").className).toBe("dd-dialog-headline");
    expect(screen.getByText("The device is not ready.").className).toBe("dd-dialog-detail");
  });

  it("puts the main button first, as the default: focused, so Enter presses it", async () => {
    let result: boolean | undefined;
    wrap(<Ask onResult={(v) => { result = v; }} />);
    await act(async () => { fireEvent.click(screen.getByText("ask")); });
    const buttons = [...document.querySelectorAll(".dd-dialog-actions button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Retry", "Cancel"]);
    expect(document.activeElement).toBe(buttons[0]);
    expect(buttons[0].classList.contains("dd-dialog-default")).toBe(true);
    await act(async () => { fireEvent.click(buttons[0]); });
    expect(result).toBe(true);
  });

  it("keeps a plain message plain, and an alert's OK the default", async () => {
    wrap(<AlertButton />);
    await act(async () => { fireEvent.click(screen.getByText("alert")); });
    expect(document.querySelector(".dd-dialog-icon")).toBeNull();
    expect(screen.getByText("Something happened").className).toBe("dd-dialog-message");
    expect(document.activeElement?.textContent).toBe("OK");
  });

  it("leaves a prompt's focus in its box", async () => {
    wrap(<PromptButton onResult={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByText("prompt")); });
    expect(document.activeElement?.tagName).toBe("INPUT");
  });
});

describe("DialogProvider — an app's own icons", () => {
  it("shows the app's picture for an icon it gives, and the library's drawing for the rest", async () => {
    function Both() {
      const dialog = useDialog();
      return (
        <>
          <button onClick={() => dialog.alert("Gone", { icon: "error", detail: "It's gone." })}>error</button>
          <button onClick={() => dialog.alert("Hm", { icon: "info", detail: "Fine." })}>info</button>
        </>
      );
    }
    render(<DialogProvider icons={{ error: "/error.png" }}><Both /></DialogProvider>);
    await act(async () => { fireEvent.click(screen.getByText("error")); });
    expect(document.querySelector("img.dd-dialog-icon--error")?.getAttribute("src")).toBe("/error.png");
    await act(async () => { fireEvent.click(screen.getByText("OK")); });
    await act(async () => { fireEvent.click(screen.getByText("info")); });
    expect(document.querySelector("svg.dd-dialog-icon--info")).toBeInTheDocument();
  });
});

describe("DialogProvider — the focus", () => {
  function Typing() {
    const dialog = useDialog();
    return (
      <>
        <input aria-label="typing" />
        <button onClick={() => dialog.alert("No program", { icon: "info", detail: "None." })}>open</button>
        <button onClick={async () => { await dialog.alert("First"); await dialog.alert("Second"); }}>two</button>
      </>
    );
  }

  it("goes back where it was when the dialog closes", async () => {
    wrap(<Typing />);
    const input = screen.getByLabelText("typing");
    input.focus();
    await act(async () => { fireEvent.click(screen.getByText("open")); });
    expect(document.activeElement?.textContent).toBe("OK");
    await act(async () => { fireEvent.click(screen.getByText("OK")); });
    expect(document.activeElement).toBe(input);
  });

  it("moves to the next dialog's default button when one follows another", async () => {
    wrap(<Typing />);
    screen.getByLabelText("typing").focus();
    await act(async () => { fireEvent.click(screen.getByText("two")); });
    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
    expect(screen.getByText("Second")).toBeInTheDocument();
    expect(document.activeElement?.textContent).toBe("OK");
  });
});
