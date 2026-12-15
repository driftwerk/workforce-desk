import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState, type MouseEvent } from "react";
import { inApp } from "../platform";
import { isNightly, stableOf } from "../updates/channel";
import { useUi } from "./ui";
import shippedHub from "../../hub.ref?raw";

/** The hub this Desk ships, as its commit's short form (hub.ref, read at
 *  build time). */
export const HUB_REVISION = shippedHub.trim().slice(0, 7);

/** How the sidebar shows a version: `0.2.93`, or `0.2.93.42` for
 *  `0.2.93-nightly.20261210.42`. */
export const shortVersion = (version: string): string =>
  isNightly(version)
    ? `${stableOf(version)}.${version.trim().split(".").at(-1)}`
    : version.trim().replace(/^v/, "");

/** The Desk that's running, small beside the wordmark: hovering gives its
 *  full version and the hub it ships, clicking opens Settings → Help.
 *  Nothing until it's read. */
export function DeskVersion() {
  const [version, setVersion] = useState("");
  useEffect(() => {
    if (!inApp) return;
    let live = true;
    void getVersion().then(
      (v) => live && setVersion(v),
      () => {},
    );
    return () => void (live = false);
  }, []);
  if (!version) return null;
  return (
    <button
      type="button"
      className="wordmark-version"
      title={`Desk ${version}${HUB_REVISION ? ` · hub ${HUB_REVISION}` : ""}. Open Settings → Help`}
      // The wordmark drags the window; this is a button, not a handle.
      onMouseDown={(e: MouseEvent) => e.stopPropagation()}
      onClick={() => useUi.getState().openSettings("help")}
    >
      {shortVersion(version)}
    </button>
  );
}
