import { type CSSProperties, type ReactNode } from "react";
import "./Tag.css";

export interface TagProps {
  children: ReactNode;
  /** The theme's iridescent surface (a thin-film shimmer in Pastelcore). */
  iridescent?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** A small label, e.g. for a list of technologies or categories. */
export function Tag({ children, iridescent = false, className, style }: TagProps) {
  return (
    <span className={["dd-tag", iridescent && "dd-tag--iridescent", className].filter(Boolean).join(" ")} style={style}>
      <svg className="dd-tag-sparkle" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M8 1Q9 7 15 8Q9 9 8 15Q7 9 1 8Q7 7 8 1z" strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
      {children}
    </span>
  );
}
