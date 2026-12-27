import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/docs")({
  component: DocsPage,
});

const REPOSITORY_URL = "https://github.com/maziazi-labs/sikto";

interface CodeLine {
  text: string;
  /** The line to look at. */
  key?: boolean;
}

// Commands run from a clone until the sikto npm package is published.
const DEMO_CODE: readonly CodeLine[] = [
  { text: `git clone ${REPOSITORY_URL} && cd sikto` },
  { text: "pnpm install" },
  { text: "pnpm --filter sikto build" },
  { text: "node packages/cli/dist/cli.js demo", key: true },
];

const WRAP_CODE: readonly CodeLine[] = [
  { text: 'import { siktoWrap } from "@sikto/sdk";' },
  { text: "" },
  { text: "const tools = siktoWrap(", key: true },
  { text: "  {" },
  { text: "    getCharge: async ({ id }) => stripe.charges.retrieve(id)," },
  { text: "    createRefund: async (args) => stripe.refunds.create(args)," },
  { text: "  }," },
  { text: '  { orgId: "acme", agentId: "billing-agent" },', key: true },
  { text: ");" },
];

// From docs/public/mcp-hedra.md, with the cloned CLI in place of the
// unpublished sikto binary.
const PROXY_CODE: readonly CodeLine[] = [
  { text: "node packages/cli/dist/cli.js proxy -- \\", key: true },
  { text: "  npx -y mcp-remote https://mcp.hedra.com" },
];

const APPROVE_POINTS = [
  "Sikto reads production again and compares it with what the agent saw.",
  "If a value changed, the merge stops and you choose what to do.",
  "Steps that can be undone run first. Refunds and emails run last.",
  "If a step fails, the steps that wait for it do not run. Sikto never retries it silently.",
] as const;

// WorkOS and Sentry are listed only once they work on the live URL
// (WorkOS after #85, Sentry after #84); both are still open, so they
// are intentionally absent here.
const SERVICES: readonly { name: string; line: string }[] = [
  {
    name: "Convex",
    line: "Keeps every plan, checks production again and updates this page at once.",
  },
  {
    name: "Hedra",
    line: "Makes the video, the image and the voice-over when you connect a key. Without a key it is simulated.",
  },
  {
    name: "Mastra",
    line: "Runs the billing agent when you press Run agent again in Demo controls.",
  },
];

const SECTIONS = [
  { id: "offline-demo", title: "Try the offline demo" },
  { id: "wrap", title: "Wrap your own tools" },
  { id: "mcp", title: "Put Sikto in front of an MCP server" },
  { id: "approve", title: "What happens when you approve" },
  { id: "services", title: "What runs behind this demo" },
] as const;

const H2 =
  "text-title font-medium leading-tight tracking-[-0.01em] text-ink-primary";

function CodeBlock({ lines }: { lines: readonly CodeLine[] }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <pre
        tabIndex={0}
        className="overflow-x-auto bg-surface-raised py-4 text-support text-ink-primary -outline-offset-2 lg:rounded-panel"
      >
        <code className="block w-max min-w-full">
          {lines.map((line, index) => (
            <span
              key={index}
              className={`block border-l px-4 py-1 ${
                line.key
                  ? "border-role-agent bg-surface-hover"
                  : "border-transparent"
              }`}
            >
              {line.text || " "}
              {"\n"}
            </span>
          ))}
        </code>
      </pre>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard
            .writeText(lines.map((line) => line.text).join("\n"))
            .then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            });
        }}
        className="mx-4 mt-4 min-h-11 text-review font-medium text-ink-primary hover:underline lg:mx-0"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function CodeSection({
  id,
  title,
  text,
  lines,
}: {
  id: string;
  title: string;
  text: string;
  lines: readonly CodeLine[];
}) {
  return (
    <section id={id} className="flex scroll-mt-4 flex-col gap-4 pt-10">
      <div className="flex flex-col gap-1 px-4 lg:px-0">
        <h2 className={H2}>{title}</h2>
        <p className="text-body text-ink-body">{text}</p>
      </div>
      <CodeBlock lines={lines} />
    </section>
  );
}

/** The last section whose heading passed the top third of the window. */
function useCurrentSection(): string {
  const [current, setCurrent] = useState<string>(SECTIONS[0].id);
  useEffect(() => {
    const update = () => {
      const atEnd =
        window.scrollY > 0 &&
        window.innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 2;
      const passed = SECTIONS.filter((section) => {
        const top = document.getElementById(section.id)?.getBoundingClientRect().top;
        return top !== undefined && top < window.innerHeight / 3;
      });
      const next = atEnd ? SECTIONS.at(-1) : passed.at(-1);
      setCurrent((next ?? SECTIONS[0]).id);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);
  return current;
}

function DocsPage() {
  const current = useCurrentSection();

  return (
    <div className="border-t border-line-hairline lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <details className="group border-b border-line-hairline px-4 lg:hidden">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-review font-medium text-ink-primary [&::-webkit-details-marker]:hidden">
          On this page
          <svg
            aria-hidden="true"
            viewBox="0 0 8 4"
            className="h-1 w-2 overflow-visible fill-none stroke-current stroke-[1.5] group-open:rotate-180"
          >
            <path d="m0 0 4 4 4-4" />
          </svg>
        </summary>
        {SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            onClick={(event) =>
              event.currentTarget.closest("details")?.removeAttribute("open")
            }
            className="flex min-h-12 items-center border-t border-line-hairline text-review text-ink-primary"
          >
            {section.title}
          </a>
        ))}
      </details>

      <nav
        aria-label="On this page"
        className="sticky top-0 hidden self-start px-12 py-8 lg:block"
      >
        {SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            {...(section.id === current
              ? { "aria-current": "location" as const }
              : {})}
            className={`flex min-h-11 items-center border-l py-1 pl-4 text-review hover:text-ink-primary ${
              section.id === current
                ? "border-ink-primary font-medium text-ink-primary"
                : "border-line-hairline text-ink-muted"
            }`}
          >
            {section.title}
          </a>
        ))}
      </nav>

      <div className="min-w-0 pb-12 pt-6 lg:pb-16 lg:pr-12 lg:pt-8">
        <div className="flex flex-col items-start gap-2 px-4 lg:px-0">
          <h1 className="text-headline-phone font-medium leading-[1.12] tracking-[-0.02em] text-ink-primary">
            Put Sikto in front of your agent
          </h1>
          <p className="text-body text-ink-body">
            Sikto is not on npm yet, so these commands run from a clone.
          </p>
          <a
            href={REPOSITORY_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="flex min-h-11 items-center text-review font-medium text-ink-primary hover:underline"
          >
            Open the code on GitHub
          </a>
        </div>

        <CodeSection
          {...SECTIONS[0]}
          text="Works without an API key. It opens a local list of pull requests."
          lines={DEMO_CODE}
        />
        <CodeSection
          {...SECTIONS[1]}
          text="Reads pass through. Writes wait for a person."
          lines={WRAP_CODE}
        />
        <CodeSection
          {...SECTIONS[2]}
          text="This one is Hedra. Any server that uses stdio works."
          lines={PROXY_CODE}
        />

        <section id={SECTIONS[3].id} className="scroll-mt-4 px-4 pt-10 lg:px-0">
          <h2 className={H2}>{SECTIONS[3].title}</h2>
          <ol className="divide-y divide-line-hairline text-body text-ink-body">
            {APPROVE_POINTS.map((point, index) => (
              <li key={point} className="flex gap-4 py-3">
                <span className="font-medium text-ink-muted">{index + 1}</span>
                {point}
              </li>
            ))}
          </ol>
        </section>

        <section id={SECTIONS[4].id} className="scroll-mt-4 px-4 pt-10 lg:px-0">
          <h2 className={H2}>{SECTIONS[4].title}</h2>
          <dl className="divide-y divide-line-hairline text-body">
            {SERVICES.map((service) => (
              <div key={service.name} className="flex gap-4 py-3">
                <dt className="w-24 shrink-0 font-medium text-ink-primary">
                  {service.name}
                </dt>
                <dd className="text-ink-body">{service.line}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
