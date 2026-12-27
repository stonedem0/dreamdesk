import {
  useRef,
  useState,
  useEffect,
  useCallback,
  createContext,
  useContext,
  type ReactNode,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "./Button";
import "./Dialog.css";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface DialogAction {
  label: string;
  variant?: "primary" | "ghost" | "help";
  onClick: () => void;
  /** The default button: focused when the dialog opens, so Enter presses it, and drawn as the default. */
  isDefault?: boolean;
}

/** The picture beside a dialog's message, as Windows' message boxes had: what kind of message it is. */
export type DialogIcon = "error" | "warning" | "info" | "question";

/** What an alert or confirm says: its message, which becomes a bold headline when there's a `detail` under it. */
export interface DialogMessageOptions {
  title?: string;
  /** The picture beside the message. */
  icon?: DialogIcon;
  /** The plain reason or what to do, under the message ("Put a disk in the drive, then try again."). */
  detail?: string;
}

export interface DialogProps {
  title?: string;
  isOpen: boolean;
  onClose?: () => void;
  actions?: DialogAction[];
  children?: ReactNode;
  size?: "sm" | "md" | "lg";
  closeOnBackdrop?: boolean;
  className?: string;
}

export interface DialogAPI {
  alert: (message: string, opts?: DialogMessageOptions & { ok?: string }) => Promise<void>;
  confirm: (message: string, opts?: DialogMessageOptions & { ok?: string; cancel?: string }) => Promise<boolean>;
  prompt: (message: string, opts?: { title?: string; ok?: string; cancel?: string; defaultValue?: string; placeholder?: string }) => Promise<string | null>;
  /** Shows one button per choice and resolves to its value, or null if the dialog is dismissed. */
  choose: <T extends string>(message: string, opts: { title?: string; choices: DialogChoice<T>[] }) => Promise<T | null>;
}

export interface DialogChoice<T extends string = string> {
  label: string;
  value: T;
  primary?: boolean;
}

// ── Controlled Dialog ─────────────────────────────────────────────────────────

export function Dialog({
  title = "Dialog",
  isOpen,
  onClose,
  actions,
  children,
  size = "sm",
  closeOnBackdrop = true,
  className,
}: DialogProps) {
  const [rendered, setRendered] = useState(isOpen);
  const [closing, setClosing] = useState(false);
  // Opening or closing: adjust while rendering, rather than in an effect after
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setRendered(true);
      setClosing(false);
    } else if (rendered) {
      setClosing(true);
    }
  }

  // Opening, the default button takes the focus (Enter presses it); closing, the focus goes back where it was,
  // unless something else took it meanwhile (a window the dialog's button opened)
  const boxRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const box = boxRef.current;
    if (isOpen) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !box?.contains(active)) returnTo.current = active;
      box?.querySelector<HTMLElement>(".dd-dialog-default")?.focus();
      return;
    }
    const back = returnTo.current;
    returnTo.current = null;
    const now = document.activeElement;
    const focusIsOurs = !now || now === document.body || !!box?.contains(now);
    if (back?.isConnected && focusIsOurs) back.focus();
  }, [isOpen]);

  useEffect(() => {
    if (!rendered) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rendered, onClose]);

  if (!rendered) return null;

  return createPortal(
    <div
      className="dd-dialog-backdrop"
      onClick={closeOnBackdrop ? onClose : undefined}
    >
      <div
        ref={boxRef}
        className={["dd-dialog", closing ? "dd-dialog--closing" : "", size !== "sm" ? `dd-dialog--${size}` : "", className].filter(Boolean).join(" ")}
        onClick={(e) => e.stopPropagation()}
        onAnimationEnd={() => { if (closing) setRendered(false); }}
      >
        <div className="dd-win">
          <div className="dd-win-header dd-win-header--no-move">
            <div className="dd-win-title-group">
              <span className="dd-win-title">{title}</span>
            </div>
            <div className="dd-win-controls">
              <button className="dd-btn--close" aria-label="close" onClick={onClose} />
            </div>
          </div>
          <div className="dd-win-body">{children}</div>
          {actions && actions.length > 0 && (
            <div className="dd-dialog-actions">
              {actions.map((a, i) => (
                <Button
                  key={i}
                  variant={a.variant ?? "ghost"}
                  onClick={a.onClick}
                  className={a.isDefault ? "dd-dialog-default" : undefined}
                >
                  {a.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── Imperative API ────────────────────────────────────────────────────────────

const DialogContext = createContext<DialogAPI | null>(null);

export function useDialog(): DialogAPI {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error("useDialog must be used inside <DialogProvider>");
  return ctx;
}

/** The icons, drawn as Windows 98's were: an error's red X, a warning's triangle, an i, a question mark. */
function DialogIconImage({ icon, src }: { icon: DialogIcon; src?: string }) {
  if (src) return <img className={`dd-dialog-icon dd-dialog-icon--${icon}`} src={src} alt="" width={32} height={32} />;
  return (
    <svg className={`dd-dialog-icon dd-dialog-icon--${icon}`} width="32" height="32" viewBox="0 0 40 40" aria-hidden="true">
      {icon === "warning" ? (
        <>
          <path className="dd-dialog-icon-fill" d="M20 4L37 35H3Z" strokeLinejoin="round" />
          <path className="dd-dialog-icon-mark" d="M20 15v10M20 29v2" strokeWidth="3" />
        </>
      ) : (
        <>
          <circle className="dd-dialog-icon-fill" cx="20" cy="20" r="17" />
          {icon === "error" && <path className="dd-dialog-icon-mark" d="M13 13l14 14M27 13L13 27" strokeWidth="3" />}
          {icon === "info" && <path className="dd-dialog-icon-mark" d="M20 18v11M20 11v2" strokeWidth="3" />}
          {icon === "question" && <path className="dd-dialog-icon-mark" d="M15 15a5 5 0 1 1 7 4.6c-1.3.6-2 1.4-2 2.9V24M20 28v2" strokeWidth="2.6" fill="none" />}
        </>
      )}
    </svg>
  );
}

type MessageParts = { icon?: DialogIcon; detail?: string };

type PendingState =
  | ({ type: "alert"; title: string; message: string; ok: string; resolve: () => void } & MessageParts)
  | ({ type: "confirm"; title: string; message: string; ok: string; cancel: string; resolve: (v: boolean) => void } & MessageParts)
  | { type: "prompt"; title: string; message: string; ok: string; cancel: string; placeholder: string; defaultValue: string; resolve: (v: string | null) => void }
  | { type: "choose"; title: string; message: string; choices: DialogChoice[]; resolve: (v: string | null) => void };

export function DialogProvider({ children, icons }: {
  children: ReactNode;
  /** An app's own pictures for the icons (image addresses), drawn in its icons' style; the rest keep the library's. */
  icons?: Partial<Record<DialogIcon, string>>;
}) {
  const [pending, setPendingState] = useState<PendingState | null>(null);
  const [promptValue, setPromptValue] = useState("");
  // Keep the last dialog so its content stays visible during the close animation
  const [lastPending, setLastPending] = useState<PendingState | null>(null);
  const setPending = (next: PendingState | null) => {
    setPendingState(next);
    if (next) setLastPending(next);
  };
  const displayPending = pending ?? lastPending;

  const dismiss = useCallback((value: unknown) => {
    (pending?.resolve as ((v: unknown) => void) | undefined)?.(value);
    setPendingState(null);
  }, [pending]);

  const api: DialogAPI = {
    alert: (message, opts = {}) =>
      new Promise<void>((resolve) =>
        setPending({ type: "alert", message, title: opts.title ?? "Alert", ok: opts.ok ?? "OK", icon: opts.icon, detail: opts.detail, resolve })
      ),
    confirm: (message, opts = {}) =>
      new Promise<boolean>((resolve) =>
        setPending({ type: "confirm", message, title: opts.title ?? "Confirm", ok: opts.ok ?? "OK", cancel: opts.cancel ?? "Cancel", icon: opts.icon, detail: opts.detail, resolve })
      ),
    prompt: (message, opts = {}) => {
      setPromptValue(opts.defaultValue ?? "");
      return new Promise<string | null>((resolve) =>
        setPending({ type: "prompt", message, title: opts.title ?? "Input", ok: opts.ok ?? "OK", cancel: opts.cancel ?? "Cancel", placeholder: opts.placeholder ?? "", defaultValue: opts.defaultValue ?? "", resolve })
      );
    },
    choose: <T extends string>(message: string, opts: { title?: string; choices: DialogChoice<T>[] }) =>
      new Promise<T | null>((resolve) =>
        setPending({ type: "choose", message, title: opts.title ?? "Choose", choices: opts.choices, resolve: resolve as (v: string | null) => void })
      ),
  };

  // As Windows ordered them: the main button first, the default, then Cancel
  const actions: DialogAction[] = [];
  if (displayPending?.type === "alert") {
    actions.push({ label: displayPending.ok, variant: "primary", isDefault: true, onClick: () => dismiss(undefined) });
  } else if (displayPending?.type === "confirm") {
    actions.push({ label: displayPending.ok, variant: "primary", isDefault: true, onClick: () => dismiss(true) });
    actions.push({ label: displayPending.cancel, variant: "ghost", onClick: () => dismiss(false) });
  } else if (displayPending?.type === "prompt") {
    // The box has the focus here: Enter there is OK
    actions.push({ label: displayPending.ok, variant: "primary", onClick: () => dismiss(promptValue) });
    actions.push({ label: displayPending.cancel, variant: "ghost", onClick: () => dismiss(null) });
  } else if (displayPending?.type === "choose") {
    for (const c of displayPending.choices) {
      actions.push({ label: c.label, variant: c.primary ? "primary" : "ghost", onClick: () => dismiss(c.value) });
    }
  }

  const handlePromptKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") dismiss(promptValue);
  };

  return (
    <DialogContext.Provider value={api}>
      {children}
      <Dialog
        title={displayPending?.title}
        isOpen={!!pending}
        onClose={() => {
          if (pending?.type === "confirm") dismiss(false);
          else if (pending?.type === "prompt" || pending?.type === "choose") dismiss(null);
          else dismiss(undefined);
        }}
        actions={actions}
        closeOnBackdrop={false}
      >
        {displayPending && (
          <>
            {(displayPending.type === "alert" || displayPending.type === "confirm") && (displayPending.icon || displayPending.detail) ? (
              <div className="dd-dialog-body">
                {displayPending.icon && <DialogIconImage icon={displayPending.icon} src={icons?.[displayPending.icon]} />}
                <div className="dd-dialog-text">
                  {displayPending.detail ? (
                    <>
                      <p className="dd-dialog-headline">{displayPending.message}</p>
                      <p className="dd-dialog-detail">{displayPending.detail}</p>
                    </>
                  ) : (
                    <p className="dd-dialog-message">{displayPending.message}</p>
                  )}
                </div>
              </div>
            ) : (
              <p className="dd-dialog-message">{displayPending.message}</p>
            )}
            {displayPending.type === "prompt" && (
              <div style={{ padding: "0 0.5rem 0.25rem" }}>
                <input
                  className="dreamdesk-input dd-dialog-prompt-input"
                  type="text"
                  value={promptValue}
                  placeholder={displayPending.placeholder}
                  autoFocus
                  onChange={(e) => setPromptValue(e.target.value)}
                  onKeyDown={handlePromptKey}
                />
              </div>
            )}
          </>
        )}
      </Dialog>
    </DialogContext.Provider>
  );
}
