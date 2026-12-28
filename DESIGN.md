# DESIGN.md: Sikto

Status: final, approved by the maintainer on 26 December 2026. Source: `design/app.figcraft`. Token values: `design/tokens.json`. Data sources: `design/DATA_MAP.md`.

## 1. Direction

Sikto is where a person decides whether an AI agent may change production. A judge must understand it in one minute; a developer must be able to work in it.

One idea carries the product: **three slabs**. What the agent saw, what production says now, what the agent wants. They sit joined in a row. When production changes, its slab **slips out of line**. That slip is the conflict. Each screen has only **one large slab group**.

- Dark only, on neutral graphite, for every page and for `sikto demo`. Hue carries meaning, so the surface has none.
- IBM Plex Sans; IBM Plex Mono for ids, hashes and raw field paths only. Self-hosted.
- Shared components live in `packages/ui` and also run in the offline CLI.

## 2. Tokens

- `surface.canvas`, `surface.raised`: page, then dialogs and fields. Lists sit on the page, not in cards.
- `line.hairline`, `line.control`: dividers, then the edge of anything a person can operate.
- `ink.primary`: titles, values, the primary button, the "seen" slab, finished steps with a check.
- `ink.body`, `ink.muted`, `ink.on-slab`: sentences, metadata, text on a solid slab or primary button.
- `role.agent`: what the agent wants, and the focus ring.
- `role.production`: what production says now.
- `role.permanent`: cannot be undone, or failed. Also uses a diagonal hatch for colour-blind readers.

Colour appears as solid slabs or plain coloured text, always with a word. Simulated is `ink.muted` with a dashed `line.control` edge. Text is `text.body` on Start, `text.review` on Review, never below `text.support`.

## 3. Screens and components

- **Start** `/`: headline and one sentence on what Sikto does, then the two cases side by side, the $99 refund first with the primary button. Both are visible without scrolling at 1440 x 900 and 390 x 844. Below them the slabs with the refund as the example, one line on what happens without Sikto, and a piece of Review.
- **Review** `/review`: the order of a GitHub pull request. Title and state, tabs for Changes and Plan details, step list on the left, selected step on the right, merge box fixed at the bottom. The first step that cannot be undone is selected first. Each step title shows once. Only email and Hedra steps have Edit.
- **Guide**: a four-step strip above the title that a visitor can hide.
- **Teammate card**: under the title of an open pull request. One button changes production as another person would, on the same record the Production page edits. Then the card says "Production changed" until the approval.
- **Pull request list**: title, state and number of steps, nothing else.
- **Demo controls**: a small panel, closed by default. The Hedra key sits in Demo controls. The failure switch names the step it breaks in the open pull request.
- **Hedra campaign**: a normal pull request with three separate paid jobs. The slabs show the simulated wallet and the cost of the whole plan. Simulated prices follow the public Hedra price list. Every price says that it is simulated, or that Hedra quoted it. A simulated job made no file, so it shows no link.
- **Conflict**: a dialog below the header with the three slabs and one choice under each. Force apply is off in this demo and says why.
- **Sign in** `/sign-in`, `/account`: optional, with WorkOS. The header shows the person's name, the merge box says who approves, and Audit says who approved. Every sign-in page has a way on without an account.
- **Production** `/production/$sessionId`: a `role.production` column. The visitor is now the other person. It shows the record of the open pull request: the charge, or the Hedra wallet.
- **Audit** `/audit`: three lanes, Agent, Reviewer and Sikto, in time order.
- **Docs** `/docs`: commands run from a clone until the npm package is published, and one line for each service that runs behind the demo. List a service only when it is live. Page not found and the polish of the billing recovery come after the submission.

Components:

- **Button:** primary, secondary, danger. At least 44 px tall. One primary per view.
- **Hold button:** only for a pull request with a step that cannot be undone.
- **Step row:** waiting, running, done, failed, left out, not run, production changed. The **point of no return** is a hatched line between rows.

On a phone the slabs stack and production slips sideways, the selected step opens inside the list, the conflict dialog fills the screen, and Audit is one list. Each data view has default, loading, empty and error states.

## 4. Motion

Motion shows what just changed. It plays once, never loops, and never follows the scroll.

- `[MOT-01]` Press: `duration.press`. Own CSS.
- `[MOT-02]` The production slab slips and its value rolls: `duration.slip`. On Start it waits until the slabs are on screen. NumberFlow for digits, MIT.
- `[MOT-03]` Hold to approve: `duration.hold`, linear. Idea: Emil Kowalski, hold to delete.
- `[MOT-04]` The merge runs down the step list: real step status. Idea: Magic UI, Animated Beam, MIT.
- `[MOT-05]` Conflict dialog enters: `duration.base`. Motion, MIT.
- `[MOT-06]` Approve becomes Merging, then Merged: `duration.base`. Torph, MIT, optional.

With reduced motion, movement is removed and every state stays readable. A keyboard user presses twice instead of holding.

## 5. Words

- "Pull request", not "Business PR". "Changes", not "Semantic diff".
- "Production changed", not "Drift detected". "When the agent looked", not "Snapshot".
- "Cannot be undone", not "Tier 3 irreversible outbox".

Start headline: "Your AI agent is about to refund $99. Someone already did." Under the slabs: "Without Sikto: the plan changes, then the refund fails." Never claim that $198 is paid out: Stripe rejects a second full refund. `planHash`, `staged://` handles, tiers and dependencies appear only under "Plan details". The interface is in English.

## 6. Sources

One idea per source; layout, words, colours and code are our own. Review order: GitHub pull requests. List and panel split: HyperUI (MIT). Step edit and Hedra cost: assistant-ui. Failed step: AI Elements. Audit: assistant-ui and Primer timelines. Docs: Starlight and HyperUI.

## 7. Never

- Copy the page layout of an existing site as a whole.
- Copy code from React Bits or Animate UI: the Commons Clause forbids redistributing it.
- Use gradients, glow, blur, purple, green, or emoji as icons.
- Use a raw colour, or a Tailwind palette class, in a component.
- Show the same step in two places, or an empty message while data is still loading.
- Fake progress with a timer.
