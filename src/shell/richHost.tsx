import { convertFileSrc } from "@tauri-apps/api/core";
import { RichHostProvider, type RemoteImage, type RichHost } from "@workforce/rich";
import type { ReactNode } from "react";
import { mentionLink } from "../mentions/Mentions";
import { openLink } from "./links";
import { RemoteImagePlaceholder } from "./RemoteImage";

/** The page a widget's custom code is drawn in, on an origin of its own
 *  (`deskframe:`, served where the webview serves it); none outside the app
 *  (the browser preview, tests), which draws it from `srcdoc`. */
const customFrame = "__TAURI_INTERNALS__" in window ? convertFileSrc("", "deskframe") : undefined;

/** What every piece of agent markdown in Desk starts from: links open through
 *  Desk, its own `desk:` links survive (one that names a ticket or a session
 *  is drawn as that mention), and a remote image is a placeholder
 *  with its caption and site. The page never loads one (its CSP bars them, and
 *  an agent's text would choose what it fetched): Desk fetches it once the
 *  person asks, or always for a site they chose, and the page draws the bytes.
 *  A widget's custom code is drawn in Desk's own frame page. */
export const DESK_RICH_HOST = {
  openUrl: openLink,
  link: (href: string, children: ReactNode) => mentionLink(href, children),
  customFrame,
  linkSchemes: ["desk"],
  remoteImages: "link",
  remoteImage: (image: RemoteImage) => <RemoteImagePlaceholder key={image.url} image={image} />,
} as const satisfies RichHost;

/** Around both windows' roots, so markdown with no host of its own (a reply as it
 *  streams, the overseer's brief, a session's last reply) follows the same rules. */
export function DeskRichHost({ children }: { children: ReactNode }) {
  return <RichHostProvider host={DESK_RICH_HOST}>{children}</RichHostProvider>;
}
