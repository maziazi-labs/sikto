import { useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";

import { verifyAuditChain } from "@sikto/core";
import { Button } from "@sikto/ui";

import { MessagePage } from "../components/message-page";
import {
  describeAudit,
  type AuditApproval,
  type AuditLane,
  type AuditStep,
  type AuditWords,
} from "../lib/audit-words";
import { displayName, useSiktoAuth } from "../lib/auth-client";
import { linkButton } from "../lib/link-button";
import { useDemoSessionId } from "../lib/use-sandbox";

export const Route = createFileRoute("/audit")({
  component: AuditPage,
});

interface SessionChangeSet {
  _id: string;
  title: string;
  status: string;
  createdAt: number;
}

interface AuditEntryDoc {
  eventType: string;
  payloadHash: string;
  prevEntryHash: string;
  entryHash: string;
  timestamp: number;
}

interface ApprovalDoc extends AuditApproval {
  actorId: string;
}

interface AuditBundle {
  changeSet: { _id: string; title: string; kind?: string };
  steps: AuditStep[];
  auditEntries: AuditEntryDoc[];
  approvals: ApprovalDoc[];
}

const listBySessionRef = makeFunctionReference<
  "query",
  { sessionId: string; orgId?: string; demoSessionId?: string },
  SessionChangeSet[]
>("changeSets:listBySession");
const getBundleRef = makeFunctionReference<
  "query",
  { changeSetId: string; orgId?: string; demoSessionId?: string },
  AuditBundle | null
>("changeSets:getBundle");

/**
 * The open pull request to audit; otherwise the newest one in the session.
 * Assumes `changeSets:listBySession` returns newest first (`order("desc")`),
 * so `list[0]` is the newest when no change set is OPEN.
 */
function pickAuditChangeSet(
  list: SessionChangeSet[] | undefined,
): SessionChangeSet | undefined {
  if (!list || list.length === 0) return undefined;
  const byAge = [...list].sort((a, b) => a.createdAt - b.createdAt);
  return byAge.find((item) => item.status === "OPEN") ?? list[0];
}

function approvedByLine(
  approvals: ApprovalDoc[],
  user: { id: string; name: string | null } | null = null,
): string {
  const approval = [...approvals]
    .reverse()
    .find((item) => item.decision === "APPROVE");
  if (!approval) return "Not approved yet";
  if (user && approval.actorId === user.id && user.name) {
    return `Approved by ${user.name}`;
  }
  return `Approved by ${approval.actorId}`;
}

/** Time of day, the same for everyone who reads the record. */
const clock = (timestamp: number) =>
  new Date(timestamp).toISOString().slice(11, 19);
const head4 = (hash: string) => (hash || "0000").slice(0, 4);

function AuditPage() {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  const { demoSessionId } = useDemoSessionId();

  if (!convexUrl) {
    return (
      <MessagePage size="small" title="The record is not connected here">
        <p>
          This page reads the Convex backend. Set VITE_CONVEX_URL and open it
          again.
        </p>
      </MessagePage>
    );
  }
  return <AuditFromConvex demoSessionId={demoSessionId} />;
}

function AuditFromConvex({ demoSessionId }: { demoSessionId: string }) {
  const list = useQuery(
    listBySessionRef,
    demoSessionId
      ? { sessionId: demoSessionId, orgId: "demo-org", demoSessionId }
      : "skip",
  ) as SessionChangeSet[] | undefined;
  const openChangeSet = pickAuditChangeSet(list);
  const bundle = useQuery(
    getBundleRef,
    demoSessionId && openChangeSet
      ? {
          changeSetId: openChangeSet._id,
          orgId: "demo-org",
          demoSessionId,
        }
      : "skip",
  ) as AuditBundle | null | undefined;

  if (!demoSessionId || list === undefined || (openChangeSet && bundle === undefined)) {
    return (
      <p role="status" className="px-4 py-8 text-body text-ink-muted lg:px-12">
        Loading the record…
      </p>
    );
  }

  if (!openChangeSet || !bundle || bundle.auditEntries.length === 0) {
    return (
      <MessagePage
        size="small"
        title="Nothing recorded yet"
        actions={
          <Link to="/review" className={linkButton("primary")}>
            Open the double-billing case
          </Link>
        }
      >
        <p>Approve a pull request and every step appears here, in order.</p>
      </MessagePage>
    );
  }

  const number =
    [...list]
      .sort((a, b) => a.createdAt - b.createdAt)
      .findIndex((item) => item._id === openChangeSet._id) + 1;
  return <AuditRecord key={openChangeSet._id} bundle={bundle} number={number} />;
}

const LANES: readonly { lane: AuditLane; does: string }[] = [
  { lane: "Agent", does: "Asks for changes" },
  { lane: "Reviewer", does: "Decides" },
  { lane: "Sikto", does: "Checks and runs" },
];

const LANE_COLOUR: Record<AuditLane, string> = {
  Agent: "bg-role-agent text-ink-on-slab",
  Reviewer: "bg-ink-primary text-ink-on-slab",
  Sikto: "bg-surface-hover text-ink-primary",
};

const LANE_COLUMN: Record<AuditLane, string> = {
  Agent: "lg:col-start-1",
  Reviewer: "lg:col-start-2",
  Sikto: "lg:col-start-3",
};

/** A copy of the record with one entry changed, to show what the check catches. */
function changeOneEntry(entries: AuditEntryDoc[]): AuditEntryDoc[] {
  const target = Math.floor(entries.length / 2);
  return entries.map((entry, index) =>
    index === target ? { ...entry, timestamp: entry.timestamp + 1000 } : entry,
  );
}

function AuditRecord({ bundle, number }: { bundle: AuditBundle; number: number }) {
  const { user } = useSiktoAuth();
  const approver = user
    ? { id: user.id, name: displayName(user) }
    : null;
  const [selected, setSelected] = useState<number | null>(null);
  const [showChangedCopy, setShowChangedCopy] = useState(false);

  const entries = showChangedCopy
    ? changeOneEntry(bundle.auditEntries)
    : bundle.auditEntries;
  const chain = verifyAuditChain(entries);
  const words = describeAudit({
    eventTypes: entries.map((entry) => entry.eventType),
    steps: bundle.steps,
    approvals: bundle.approvals,
    kind: bundle.changeSet.kind,
    number,
  });
  const brokenAt = chain.valid ? -1 : (chain.brokenAt ?? 0);

  const entry = selected === null ? undefined : entries[selected];
  if (entry && selected !== null) {
    return (
      <OneEntry
        entry={entry}
        words={words[selected]!}
        onBack={() => setSelected(null)}
      />
    );
  }

  return (
    <>
      <div className="flex flex-col gap-4 px-4 pb-6 pt-4 lg:flex-row lg:gap-6 lg:px-12 lg:py-8">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="text-headline-phone font-medium leading-[1.12] tracking-[-0.02em] text-ink-primary">
            Who did what
          </h1>
          <p className="break-words text-body text-ink-body">
            {bundle.changeSet.title}, #{number}
          </p>
          <p className="text-review text-ink-muted">
            {approvedByLine(bundle.approvals, approver)}
          </p>
        </div>
        {chain.valid ? (
          <div role="status">
            <p className="flex items-center gap-2 text-body font-medium text-ink-primary">
              <svg
                aria-hidden="true"
                viewBox="0 0 12 9"
                className="h-[9px] w-3 fill-none stroke-current stroke-2"
              >
                <path d="M1 4.5 4.5 8 11 1" />
              </svg>
              Record verified in your browser
            </p>
            <p className="text-review text-ink-muted">
              {entries.length} linked{" "}
              {entries.length === 1 ? "entry" : "entries"}. The signature is not
              checked yet.
            </p>
          </div>
        ) : (
          <div
            role="alert"
            className="max-w-[480px] border-2 border-role-permanent px-4 py-3"
          >
            <p className="text-body font-medium text-role-permanent">
              The record does not match at {clock(entries[brokenAt]!.timestamp)}
            </p>
            <p className="text-review text-ink-body">
              This entry was changed or replaced. Do not trust it or the entries
              after it.
            </p>
          </div>
        )}
      </div>

      {showChangedCopy ? (
        <div className="flex flex-col gap-3 px-4 pb-6 lg:flex-row lg:items-center lg:gap-6 lg:px-12">
          <p className="text-review text-ink-body">
            This is a copy with one time changed, to show what a failed check
            looks like. The real record did not change.
          </p>
          <TextButton onClick={() => setShowChangedCopy(false)}>
            Show the real record
          </TextButton>
        </div>
      ) : null}

      <div
        aria-hidden="true"
        className="hidden border-y border-line-hairline text-review lg:grid lg:grid-cols-3"
      >
        {LANES.map(({ lane, does }) => (
          <p key={lane} className="flex gap-3 px-12 py-3 text-ink-muted">
            <span className="font-medium text-ink-primary">{lane}</span>
            {does}
          </p>
        ))}
      </div>

      <ol className="border-t border-line-hairline lg:border-t-0">
        {entries.map((item, index) => {
          const { lane, title } = words[index]!;
          return (
            <li
              key={item.entryHash}
              className="border-b border-line-hairline lg:grid lg:grid-cols-3"
            >
              <button
                type="button"
                onClick={() => setSelected(index)}
                className={`flex min-h-18 w-full flex-col justify-center gap-1 px-4 py-3 text-left -outline-offset-4 hover:underline lg:px-12 ${LANE_COLUMN[lane]} ${
                  index === brokenAt
                    ? "border-2 border-role-permanent text-role-permanent"
                    : LANE_COLOUR[lane]
                }`}
              >
                <span className="text-review font-medium">
                  <span className="lg:hidden">
                    {lane}: {title.charAt(0).toLowerCase() + title.slice(1)}
                  </span>
                  <span className="hidden lg:inline">
                    <span className="sr-only">{lane}: </span>
                    {title}
                  </span>
                </span>
                <span className="flex w-full justify-between gap-4 font-mono text-support">
                  <span>
                    {head4(item.prevEntryHash)}…{head4(item.entryHash)}
                  </span>
                  <time dateTime={new Date(item.timestamp).toISOString()}>
                    {clock(item.timestamp)}
                  </time>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      <details className="group px-4 pb-8 pt-4 lg:px-12">
        <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-2 text-review font-medium text-ink-primary [&::-webkit-details-marker]:hidden">
          How the check works
          <Chevron />
        </summary>
        <div className="flex max-w-3xl flex-col gap-6 pt-3">
          <p className="text-body text-ink-body">
            Your browser does this itself. It does not trust what the server says.
            Times are in UTC.
          </p>
          <ol className="text-body text-ink-body">
            {CHECK_POINTS.map((point, index) => (
              <li
                key={point}
                className="flex gap-4 border-t border-line-hairline py-3"
              >
                <span className="font-medium text-ink-muted">{index + 1}</span>
                {point}
              </li>
            ))}
          </ol>
          {showChangedCopy ? null : (
            <Button
              variant="secondary"
              className="lg:self-start"
              onClick={() => {
                setShowChangedCopy(true);
                window.scrollTo({ top: 0 });
              }}
            >
              See a record that fails
            </Button>
          )}
        </div>
      </details>
    </>
  );
}

const CHECK_POINTS = [
  "Every entry has a hash of its own content and the hash of the entry before it.",
  "The browser works out each hash again and follows the links from the first entry to the last.",
  "If one entry was changed, removed or added, a link breaks and the page says where.",
  "The approval is signed too, but this page cannot check the signature yet: the public key is not published.",
] as const;

function Chevron() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 8 4"
      className="h-1 w-2 overflow-visible fill-none stroke-current stroke-[1.5] group-open:rotate-180"
    >
      <path d="m0 0 4 4 4-4" />
    </svg>
  );
}

function TextButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-11 self-start text-review font-medium text-ink-primary hover:underline"
    >
      {children}
    </button>
  );
}

function OneEntry({
  entry,
  words,
  onBack,
}: {
  entry: AuditEntryDoc;
  words: AuditWords;
  onBack: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const facts = [
    { label: "Who", value: words.lane, mono: false },
    { label: "Event", value: entry.eventType, mono: true },
    { label: "When", value: `${clock(entry.timestamp)} UTC`, mono: true },
    { label: "This entry", value: entry.entryHash, mono: true },
    {
      label: "Entry before it",
      value: entry.prevEntryHash || "None, this is the first",
      mono: true,
    },
  ];

  return (
    <div className="flex flex-col gap-6 px-4 pb-14 pt-4 lg:px-12 lg:pt-8">
      <div className="flex flex-col gap-1">
        <TextButton onClick={onBack}>Back to the record</TextButton>
        <h1 className="text-headline-phone font-medium leading-[1.12] tracking-[-0.02em] text-ink-primary">
          {words.title}
        </h1>
        <p className="text-body text-ink-body">{words.detail}</p>
      </div>
      <dl className="max-w-3xl">
        {facts.map((fact) => (
          <div
            key={fact.label}
            className="flex gap-4 border-t border-line-hairline py-3"
          >
            <dt className="w-32 shrink-0 text-review text-ink-muted">
              {fact.label}
            </dt>
            <dd
              className={`min-w-0 text-ink-primary wrap-anywhere ${
                fact.mono ? "font-mono text-support" : "text-review"
              }`}
            >
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>
      <Button
        variant="secondary"
        className="lg:self-start"
        onClick={() => {
          void navigator.clipboard
            .writeText(entry.entryHash)
            .then(() => setCopied(true));
        }}
      >
        {copied ? "Copied" : "Copy hash"}
      </Button>
    </div>
  );
}
