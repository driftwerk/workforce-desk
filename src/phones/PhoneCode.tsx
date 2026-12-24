import encodeQR from "qr";
import { useMemo } from "react";

/** The clear edge a reader needs round a code, in its squares. */
const EDGE = 4;

/** `text` as a QR code's dark squares, a path in units of one, and how many
 *  it is across with its edge. A screen has no dirt or tears to correct for,
 *  so the squares are as large as the least correction allows. */
export const squares = (text: string): { path: string; across: number } => {
  const rows = encodeQR(text, "raw", { ecc: "low", border: EDGE });
  return {
    path: rows.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join(""),
    across: rows.length,
  };
};

/** The code to scan: dark on light in every theme, as phones read it. */
export function PhoneCode({ text }: { text: string }) {
  const { path, across } = useMemo(() => squares(text), [text]);
  return (
    <svg className="phone-code" viewBox={`0 0 ${across} ${across}`} role="img" aria-label="Code to scan with your phone" shapeRendering="crispEdges">
      <path d={path} />
    </svg>
  );
}
