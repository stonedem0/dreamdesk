import { Icon } from "./Icon";
import "./DriveProperties.css";

export interface DrivePropertiesProps {
  /** The drive letter, without the colon: "C". */
  letter: string;
  /** The volume label: "DREAMDESK". */
  label: string;
  /**
   * Makes the label a box to type a new one in, as Windows 98's Label field: called as it's typed.
   * Leave it out for a drive whose name can't change (a CD).
   */
  onLabelChange?: (label: string) => void;
  /** The longest label the box takes: 11, as on FAT. */
  maxLabel?: number;
  /** What kind of drive: "Local Disk", "CD-ROM Disc". */
  type: string;
  /** Bytes. */
  used: number;
  free: number;
  capacity: number;
  icon?: string;
  className?: string;
}

const UNITS = ["KB", "MB", "GB", "TB"];

/** A size as Windows 98 showed one: "1,023 bytes", then three figures and a unit, "1.50KB", "512MB", "10.0GB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes).toLocaleString("en-US")} ${Math.round(bytes) === 1 ? "byte" : "bytes"}`;
  let value = bytes / 1024;
  let unit = 0;
  // Four figures go up a unit: 1023.9KB is 1.00MB
  while (unit < UNITS.length - 1 && Number(value.toPrecision(3)) >= 1000) {
    value /= 1024;
    unit++;
  }
  return `${value.toPrecision(3)}${UNITS[unit]}`;
}

const RX = 56;
const RY = 26;
const DEPTH = 12;

/** A slice of the pie's top, from 3 o'clock round clockwise, `from` and `to` as fractions of the whole. */
function slice(cx: number, cy: number, from: number, to: number): string {
  const point = (f: number) => {
    const a = f * 2 * Math.PI;
    return `${(cx + RX * Math.cos(a)).toFixed(2)} ${(cy + RY * Math.sin(a)).toFixed(2)}`;
  };
  return `M ${cx} ${cy} L ${point(from)} A ${RX} ${RY} 0 ${to - from > 0.5 ? 1 : 0} 1 ${point(to)} Z`;
}

/** The two slices of one layer of the pie: an ellipse for a drive that's all one or the other. */
function Layer({ cy, usedShare, side }: { cy: number; usedShare: number; side: boolean }) {
  const cx = RX + 2;
  const used = side ? "dd-drive-pie__used-side" : "dd-drive-pie__used";
  const free = side ? "dd-drive-pie__free-side" : "dd-drive-pie__free";
  if (usedShare <= 0 || usedShare >= 1) {
    return <ellipse cx={cx} cy={cy} rx={RX} ry={RY} className={usedShare >= 1 ? used : free} />;
  }
  return (
    <>
      <path d={slice(cx, cy, 0, usedShare)} className={used} />
      <path d={slice(cx, cy, usedShare, 1)} className={free} />
    </>
  );
}

/** The drive's pie: a disc seen from above, used in one colour and free in the other, as in Windows 98. */
function DrivePie({ letter, used, capacity }: { letter: string; used: number; capacity: number }) {
  const share = capacity > 0 ? Math.min(1, Math.max(0, used / capacity)) : 0;
  const percent = Math.round(share * 100);
  const top = RY + 2;
  return (
    <svg
      className="dd-drive-pie"
      viewBox={`0 0 ${RX * 2 + 4} ${RY * 2 + DEPTH + 4}`}
      role="img"
      aria-label={`Drive ${letter}: ${percent}% used, ${100 - percent}% free`}
    >
      {/* The side: the same pie, darker, stacked down from the top */}
      {Array.from({ length: DEPTH }, (_, i) => (
        <g key={i} className={i === 0 ? "dd-drive-pie__bottom" : undefined}><Layer cy={top + DEPTH - i} usedShare={share} side /></g>
      ))}
      {/* The side's left and right edges */}
      <g className="dd-drive-pie__bottom">
        <path d={`M 2 ${top} V ${top + DEPTH} M ${RX * 2 + 2} ${top} V ${top + DEPTH}`} fill="none" />
      </g>
      <g className="dd-drive-pie__top"><Layer cy={top} usedShare={share} side={false} /></g>
    </svg>
  );
}

/** The General tab of a drive's Properties, as in Windows 98: label, type, used and free space, capacity and the pie. */
export function DriveProperties({ letter, label, onLabelChange, maxLabel = 11, type, used, free, capacity, icon, className }: DrivePropertiesProps) {
  const row = (name: string, bytes: number, swatch?: "used" | "free") => (
    <tr>
      <td className="dd-drive-props__name">
        {swatch && <span className={`dd-drive-props__swatch dd-drive-pie__${swatch}`} aria-hidden="true" />}
        {name}
      </td>
      <td className="dd-drive-props__bytes">{bytes.toLocaleString("en-US")} bytes</td>
      <td className="dd-drive-props__short">{formatBytes(bytes)}</td>
    </tr>
  );
  return (
    <div className={["dd-drive-props", className].filter(Boolean).join(" ")}>
      <div className="dd-drive-props__head">
        {icon && <Icon src={icon} size={32} />}
        {onLabelChange ? (
          <input
            className="dd-drive-props__label dd-drive-props__label--edit"
            aria-label="Label"
            value={label}
            maxLength={maxLabel}
            spellCheck={false}
            onChange={(e) => onLabelChange(e.target.value)}
          />
        ) : (
          <span className="dd-drive-props__label">{label}</span>
        )}
      </div>
      <hr className="dd-drive-props__rule" />
      <div className="dd-drive-props__type"><span className="dd-drive-props__name">Type:</span><span>{type}</span></div>
      <hr className="dd-drive-props__rule" />
      <table className="dd-drive-props__space">
        <tbody>
          {row("Used space:", used, "used")}
          {row("Free space:", free, "free")}
        </tbody>
      </table>
      <hr className="dd-drive-props__rule" />
      <table className="dd-drive-props__space">
        <tbody>{row("Capacity:", capacity)}</tbody>
      </table>
      <div className="dd-drive-props__pie">
        <DrivePie letter={letter} used={used} capacity={capacity} />
        <span>Drive {letter}</span>
      </div>
    </div>
  );
}
