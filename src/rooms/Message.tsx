import { ProposalCards } from "../settings/ThemeProposals";
import { RichHostProvider, RichMarkdown, type RichHost } from "@workforce/rich";
import { memo, useMemo, type ReactNode } from "react";
import { Attachments, type FileHome } from "../attachments/Attachments";
import { RoutedApproval } from "../chat/Approvals";
import { BatchCard } from "../chat/BatchCard";
import { saveMadeFile } from "../attachments/save";
import { linkParts, openLink } from "../shell/links";
import { DESK_RICH_HOST } from "../shell/richHost";
import { useChat } from "../chat/store";
import { CardsOn } from "./cards";
import { learnHost } from "./learnHost";
import { CONVERSATION_DIRECTIVES, conversationDirective } from "./directives";
import type { Relayed } from "../chat/relayed";
import type { ChatMessage, DeliveryKind } from "../chat/types";
import { DeskActions } from "../overview/DeskActions";
import { isCardText } from "../crew/plan";
import { AgentMark, Mark, YouMark } from "../ui/Mark";
import type { Step } from "../hub/types";
import { stepsOf } from "./progress";
import { Steps } from "./ProgressCard";
import { ToolChips } from "../chat/WorkingRow";
import { ImageBudget } from "../shell/RemoteImage";
import { readableError } from "../chat/agentError";
import { PlanSignIn } from "../floor/PlanCards";
import { TicketKeys } from "../board/TicketChip";
import { commandMarkdown, shownText } from "../chat/commands";
import { formAnswerParts } from "../chat/forms";
import { SetupCards, setupsSince } from "../chat/SetupCard";
import { lonelySpan, proposalsMade, setupsStarted, type CardsAt } from "../chat/cards";
import { AwayDivider, OverseerBody, QuestionBody, overseerPost, overseerShown } from "./Overseer";
import { WorkingNote } from "./BossConversation";

/** What a delivered message is badged as, for the kinds that are shown. */
export const DELIVERY_BADGES: Partial<Record<DeliveryKind, string>> = {
  reminder: "Reminder",
  job: "Scheduled job",
  workflow: "Workflow",
  check_in: "Check-in",
  approval: "Approval",
  monitor: "Monitor",
  notification: "Notification",
  quick_reply: "Quick reply",
};

/** What a boss's update is labelled, after its time: a word, not a
 *  badge. */
export const DELIVERY_KINDS: Partial<Record<DeliveryKind, string>> = {
  update: "update",
  away: "while you were away",
};

export const time = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** Plain text with its links clickable (the web's, and Desk's own), and
 *  the keys of tickets on the board as their chips. */
function Linked({ text }: { text: string }) {
  return (
    <>
      {linkParts(text).map((p, i) =>
        p.kind === "text" ? (
          <TicketKeys key={i} text={p.text} />
        ) : (
          <a
            key={i}
            href={p.url}
            onClick={(e) => {
              e.preventDefault();
              openLink(p.url);
            }}
          >
            {p.text}
          </a>
        ),
      )}
    </>
  );
}

/** An error a turn ended with, in plain words: signing in where that's what
 *  would help, and the hub's own words folded away. */
export function TurnError({ raw }: { raw: string }) {
  const said = readableError(raw);
  return (
    <>
      <p className="msg-text state-blocked">
        <Linked text={said.text} />
      </p>
      {said.signIn && (
        <div className="plan-signin">
          <PlanSignIn kind={said.signIn} />
        </div>
      )}
      {said.details && (
        <details className="msg-steps">
          <summary className="small">Details</summary>
          <p className="small muted">{said.details}</p>
        </details>
      )}
    </>
  );
}

const fullTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d.toLocaleString([], { dateStyle: "full", timeStyle: "short" });
};

/** A message, rendered again only when what it's given changes: so those
 *  who show it keep what they give it the same. */
export const Message = memo(function Message({
  message,
  author,
  authorKey,
  youOn = null,
  home,
  relayed,
  origin,
  steps,
  stepsInChip,
  answered,
  chips,
  onSubmitForm,
  onRetry,
  onRemove,
  setupsAfter,
  setupsBy,
  proposalsAfter,
  proposalsBy,
  folded,
  bossChat,
}: {
  message: ChatMessage;
  author: string;
  /** The author's agent key, when an agent wrote it. */
  authorKey?: string;
  /** The key of the boss's conversation it is in, for a boss that runs as
   *  one. */
  bossChat?: string;
  /** The hub whose places this is in (null or none: Desk's own), whose
   *  picture of you shows on what you said. */
  youOn?: string | null;
  home?: string;
  /** The hub and agent of the conversation it is in: where its files are,
   *  unless a file names its own, and where an approval it asks for is
   *  decided. */
  origin?: FileHome;
  /** A turn the overseer sent on, shown as from it (or from you, saying yes
   *  to it), not as something you typed. */
  relayed?: Relayed | null;
  /** The tools an agent's turn ran for it, shown folded away. */
  steps?: readonly Step[];
  /** Its steps open from the chip under it, so neither they nor its tools
   *  show in it. */
  stepsInChip?: boolean;
  /** A form in it was answered already: it stays locked. */
  answered?: boolean;
  /** Notes beside its time: where an answer went, where a copy came from. */
  chips?: ReactNode;
  /** Resolves true once the answer is on its way; false unlocks the form. */
  onSubmitForm: (summary: string, values: Record<string, unknown>) => boolean | Promise<boolean>;
  /** Sends a message that wasn't delivered again. */
  onRetry?: (id: string) => void;
  /** Takes a message that wasn't delivered away. */
  onRemove?: (id: string) => void;
  /** A working note of a turn that told you something: folded away under
   *  what it told, one muted line. */
  folded?: boolean;
} & CardsAt) {
  const hubs = useChat((s) => s.hubs);
  const fileHub = origin ? hubs.find((h) => h.id === origin.hub) : undefined;
  // A Library item an agent shows, or a Slack message it quotes, is its
  // own hub's, the conversation's; free time it shows is read from your
  // calendars on Desk's own hub.
  const host = useMemo<RichHost>(
    () => ({
      ...DESK_RICH_HOST,
      ...learnHost(fileHub, origin?.agent),
      ...(origin && { directive: conversationDirective(origin.hub), directiveNames: CONVERSATION_DIRECTIVES }),
      answered,
      saveFile: saveMadeFile,
      submitForm: async (summary, values) => onSubmitForm(summary, values),
    }),
    [onSubmitForm, answered, fileHub, origin?.hub, origin?.agent],
  );
  const setups = message.role === "assistant" ? Math.max(setupsStarted(steps), setupsStarted(message.tools)) : 0;
  const proposals = message.role === "assistant" ? Math.max(proposalsMade(steps), proposalsMade(message.tools)) : 0;
  const fromOverseer = relayed?.by === "overseer";
  const you = message.role === "user" && !fromOverseer;
  const name = fromOverseer ? relayed.overseer : you ? "You" : message.role === "system" ? "Desk" : author;
  const badge = message.delivery && DELIVERY_BADGES[message.delivery];
  const cardText = message.role === "assistant" && !!message.desk?.plan && isCardText(message.content);
  const command = !!message.command && !relayed;
  const kind = message.delivery && DELIVERY_KINDS[message.delivery];
  // The boss's updates, decisions and what it asks of you read as plain
  // text, from their extras, and their cards go inline: never a box.
  const boss = message.role === "assistant" && message.status !== "error";
  const fromExtras = boss && overseerShown(message.desk);
  const question = boss && !fromExtras && message.delivery === "question" && !!message.desk?.questions?.length;
  const unboxed = boss && overseerPost(message.desk, message.delivery);
  const note = boss && !!message.note;
  const batchCard = message.delivery === "approval" && origin && message.batch ? { hubId: origin.hub, batch: message.batch } : null;
  return (
    <>
    {boss && message.desk?.away && <AwayDivider away={message.desk.away} />}
    <article
      className={`msg msg-${fromOverseer ? "assistant" : message.role}${relayed ? " msg-relayed" : ""}${command ? " msg-command" : ""}${message.undelivered ? " msg-undelivered" : ""}${note ? " msg-working-note" : ""}`}
      data-message-id={message.id}
    >
      {you ? <YouMark hub={youOn} /> : fromOverseer || !authorKey ? <Mark name={fromOverseer ? relayed.overseer : author} /> : <AgentMark agent={authorKey} name={author} />}
      <div className="msg-body">
        <span className="msg-head">
          <b className="display">{name}</b>{" "}
          {relayed && (
            <>
              <span className="msg-via small">
                {relayed.task ? "task " : ""}via {relayed.overseer}
              </span>{" "}
            </>
          )}
          {badge && <span className="chip msg-delivery">{badge}</span>}{" "}
          {command && (
            <>
              <span className="chip msg-command-chip" title="Desk answered this itself. It isn’t kept in the conversation, so it shows only here.">
                {you ? "Command" : "Only here"}
              </span>{" "}
            </>
          )}
          <span className="faint small" title={fullTime(message.at)}>
            {home ? `${home} · ` : ""}
            {time(message.at)}
          </span>
          {kind && <span className="faint small msg-kind"> {kind}</span>}
          {note && <span className="faint small msg-kind"> working note</span>}
          {message.edited && <span className="faint small msg-edited"> (edited)</span>}
          {chips}
        </span>
        {!stepsInChip && <ToolChips tools={message.tools} live={message.status === "streaming"} />}
        {/* A plan card says all its own header does, and shows it while it can't;
            anything else the boss said with it (its closing summary) stays. */}
        {fromExtras && message.desk ? (
          <RichHostProvider host={host}>
            <CardsOn.Provider value={youOn}>
              <OverseerBody extras={message.desk} content={message.content} message={message} boss={name} bossChat={bossChat} />
            </CardsOn.Provider>
          </RichHostProvider>
        ) : question && message.content.trim() ? (
          <RichHostProvider host={host}>
            <QuestionBody content={message.content} />
          </RichHostProvider>
        ) : !message.content.trim() || cardText || batchCard ? null : message.status === "error" && message.superseded ? (
          <details className="msg-steps">
            <summary className="small">Didn’t finish · answered below</summary>
            <TurnError raw={message.content} />
          </details>
        ) : message.status === "error" ? (
          <TurnError raw={message.content} />
        ) : message.role !== "assistant" && command ? (
          <p className="msg-text">
            <code className="msg-command-text">{shownText(message.content.trim())}</code>
          </p>
        ) : you && !relayed && formAnswerParts(message.content) ? (
          <FormAnswer {...formAnswerParts(message.content)!} />
        ) : note && folded ? (
          <WorkingNote text={message.content} host={host} />
        ) : message.role !== "assistant" ? (
          <p className="msg-text">
            <Linked text={relayed?.text ?? (message.role === "user" ? shownText(message.content) : message.content)} />
          </p>
        ) : (
          <RichHostProvider host={host}>
            <div className="msg-text rich">
              <ImageBudget>
                <RichMarkdown text={command ? commandMarkdown(message.content) : message.content} streaming={message.status === "streaming"} />
              </ImageBudget>
            </div>
          </RichHostProvider>
        )}
        {!stepsInChip && steps && steps.length > 0 && (
          <details className="msg-steps">
            <summary className="small">
              What {name} did · {steps.length} step{steps.length === 1 ? "" : "s"}
            </summary>
            <Steps steps={stepsOf(steps)} />
          </details>
        )}
        {message.role === "assistant" && origin && setups > 0 && (
          <SetupCards origin={origin} since={setupsSince(message, setupsAfter)} until={setupsBy} count={setups} />
        )}
        {message.role === "assistant" && origin && proposals > 0 && (
          <ProposalCards hub={origin.hub} agent={origin.agent} {...(proposalsAfter === undefined ? lonelySpan(message) : { since: proposalsAfter, until: proposalsBy })} />
        )}
        {message.attachments && <Attachments files={message.attachments} home={origin} />}
        {message.undelivered && you && (
          <p className="msg-undelivered-note small" role="status">
            <span className="state-blocked">Not delivered</span>
            {onRetry && (
              <button type="button" className="link small" onClick={() => onRetry(message.id)}>
                Retry
              </button>
            )}
            {onRemove && (
              <button type="button" className="link small" onClick={() => onRemove(message.id)}>
                Remove
              </button>
            )}
          </p>
        )}
        {message.role === "assistant" && message.desk && <DeskActions extras={message.desk} text={cardText ? message.content : undefined} inline={unboxed} />}
        {batchCard ? (
          <BatchCard {...batchCard} said={message.content} />
        ) : (
          message.delivery === "approval" && message.requestId && origin && <RoutedApproval hubId={origin.hub} requestId={message.requestId} />
        )}
      </div>
    </article>
    </>
  );
});

/** Your answer to a form or an exercise: its summary, with the values the
 *  agent was sent folded away beneath it. */
function FormAnswer({ summary, values }: { summary: string; values: string }) {
  return (
    <>
      <p className="msg-text">
        <Linked text={summary} />
      </p>
      <details className="msg-steps">
        <summary className="small">What was sent</summary>
        <pre className="small msg-form-values">{values}</pre>
      </details>
    </>
  );
}
