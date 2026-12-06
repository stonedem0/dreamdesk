import { createContext, useContext, type ReactNode, type CSSProperties } from "react";
import { Icon } from "./Icon";
import "./Toolbar.css";
import { isImageIcon } from "../utils/icon";

type ToolbarSize = "sm" | "md" | "lg";
/** Icon pixels per size; Toolbar.css keeps labels, buttons and separators in step */
const ICON_PX: Record<ToolbarSize, number> = { sm: 18, md: 24, lg: 32 };
const ToolbarSizeContext = createContext<ToolbarSize>("md");

export interface ToolbarButtonProps {
  icon?: string;
  label?: string;
  disabled?: boolean;
  active?: boolean;
  onClick?: () => void;
  className?: string;
}

export function ToolbarButton({ icon, label, disabled, active, onClick, className }: ToolbarButtonProps) {
  const isImage = isImageIcon(icon);
  const iconPx = ICON_PX[useContext(ToolbarSizeContext)];
  return (
    <button
      type="button"
      className={[
        "dd-toolbar-btn",
        disabled && "dd-toolbar-btn--disabled",
        active && "dd-toolbar-btn--active",
        className,
      ].filter(Boolean).join(" ")}
      onClick={disabled ? undefined : onClick}
      tabIndex={disabled ? -1 : undefined}
      aria-disabled={disabled}
      aria-pressed={active}
    >
      {icon && (
        <span className="dd-toolbar-btn-icon">
          {isImage ? <Icon src={icon} size={iconPx} /> : icon}
        </span>
      )}
      {label && <span className="dd-toolbar-btn-label">{label}</span>}
    </button>
  );
}

export function ToolbarSeparator() {
  return <div className="dd-toolbar-sep" />;
}

export interface ToolbarProps {
  children?: ReactNode;
  /** Icon size, with label, button width and separators in proportion: sm 18px, md 24px (default), lg 32px. */
  size?: ToolbarSize;
  className?: string;
  style?: CSSProperties;
}

export function Toolbar({ children, size = "md", className, style }: ToolbarProps) {
  return (
    <div
      className={["dd-toolbar", size !== "md" && `dd-toolbar--${size}`, className].filter(Boolean).join(" ")}
      style={style}
      role="toolbar"
    >
      <ToolbarSizeContext.Provider value={size}>{children}</ToolbarSizeContext.Provider>
    </div>
  );
}
