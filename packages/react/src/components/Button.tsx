import { type ReactNode, type CSSProperties } from "react";

export interface ButtonProps {
  variant?: "primary" | "ghost" | "help" | "basic" | "iridescent" | "secondary" | "danger" | "success" | "warning" | "info";
  /** `xs` is the size of Windows 98's dialog buttons (about 75 x 24): for wizards and dialogs. */
  size?: "xs" | "sm" | "md" | "lg";
  disabled?: boolean;
  loading?: boolean;
  action?: string;
  minWidth?: string;
  width?: string;
  height?: string;
  fontSize?: string;
  px?: string;
  py?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Focused when it appears: a dialog's default button, which Enter presses. */
  autoFocus?: boolean;
}

export function Button({
  variant = "primary",
  size,
  disabled = false,
  loading = false,
  action,
  minWidth,
  width,
  height,
  fontSize,
  px,
  py,
  onClick,
  children,
  className,
  style,
  autoFocus,
}: ButtonProps) {
  const cssVars: CSSProperties = {
    ...(minWidth ? { "--dd-btn-min-w": minWidth } as CSSProperties : {}),
    ...(width    ? { "--dd-btn-w":     width    } as CSSProperties : {}),
    ...(height   ? { "--dd-btn-h":     height   } as CSSProperties : {}),
    ...(fontSize ? { "--dd-btn-fs":    fontSize } as CSSProperties : {}),
    ...(px       ? { "--dd-btn-px":    px       } as CSSProperties : {}),
    ...(py       ? { "--dd-btn-py":    py       } as CSSProperties : {}),
    ...style,
  };

  const classes = [
    "btn",
    `btn--${variant}`,
    disabled ? "btn--disable" : "",
    loading ? "btn--loading" : "",
    size ? `btn--size-${size}` : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <button
      className={classes}
      style={cssVars}
      disabled={disabled}
      aria-disabled={disabled ? "true" : undefined}
      aria-busy={loading ? "true" : undefined}
      tabIndex={disabled ? -1 : undefined}
      data-action={action}
      aria-label={action}
      onClick={disabled || loading ? undefined : onClick}
      autoFocus={autoFocus}
    >
      {children}
    </button>
  );
}
