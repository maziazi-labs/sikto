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

- **Start** `/`: headline, slabs edge to edge, one line on what happens without Sikto, one primary button, a piece of Review, two cases.
- **Review** `/review`: the order of a GitHub pull request. Title and state, tabs for Changes and Plan details, step list on the left, selected step on the right, merge box fixed at the bottom. The first step that cannot be undone is selected first. Each step title shows once. Only email and Hedra steps have Edit.
- **Guide**: a four-step strip above the title that a visitor can hide.
- **Demo controls** and the **pull request list**: small panels, closed by default. The Hedra key sits in Demo controls; Hedra is a normal pull request.
- **Conflict**: a dialog below the header with the three slabs and one choice under each.
- **Production** `/production/$sessionId`: a `role.production` column. The visitor is now the other person.
- **Audit** `/audit`: three lanes, Agent, Reviewer and Sikto, in time order.
- **Docs** `/docs`: commands run from a clone until the npm package is published. Recovery, workspace sign-in and page not found come after the submission.

Components:

- **Button:** primary, secondary, danger. At least 44 px tall. One primary per view.
- **Hold button:** only for a pull request with a step that cannot be undone.
- **Step row:** waiting, running, done, failed, left out, not run, production changed. The **point of no return** is a hatched line between rows.

On a phone the slabs stack and production slips sideways, the selected step opens inside the list, the conflict dialog fills the screen, and Audit is one list. Each data view has default, loading, empty and error states.

## 4. Motion

Motion shows what just changed. It plays once, never loops, and never follows the scroll.

- `[MOT-01]` Press: `duration.press`. Own CSS.
- `[MOT-02]` The production slab slips and its value rolls: `duration.slip`. NumberFlow for digits, MIT.
- `[MOT-03]` Hold to approve: `duration.hold`, linear. Idea: Emil Kowalski, hold to delete.
- `[MOT-04]` The merge runs down the step list: real step status. Idea: Magic UI, Animated Beam, MIT.
- `[MOT-05]` Conflict dialog enters: `duration.base`. Motion, MIT.
- `[MOT-06]` Approve becomes Merging, then Merged: `duration.base`. Torph, MIT, optional.

With reduced motion, movement is removed and every state stays readable. A keyboard user presses twice instead of holding.

## 5. Words

- "Pull request", not "Business PR". "Changes", not "Semantic diff".
- "Production changed", not "Drift detected". "When the agent looked", not "Snapshot".
- "Cannot be undone", not "Tier 3 irreversible outbox".

Start headline: "Your agent is about to refund the same $99 twice." Below it: "Without Sikto: the plan changes, then the refund fails." Never claim that $198 is paid out: Stripe rejects a second full refund. `planHash`, `staged://` handles, tiers and dependencies appear only under "Plan details". The interface is in English.

## 6. Sources

One idea per source; layout, words, colours and code are our own. Review order: GitHub pull requests. List and panel split: HyperUI (MIT). Step edit and Hedra cost: assistant-ui. Failed step: AI Elements. Audit: assistant-ui and Primer timelines. Docs: Starlight and HyperUI.

## 7. Never

- Copy the page layout of an existing site as a whole.
- Copy code from React Bits or Animate UI: the Commons Clause forbids redistributing it.
- Use gradients, glow, blur, purple, green, or emoji as icons.
- Use a raw colour, or a Tailwind palette class, in a component.
- Show the same step in two places, or an empty message while data is still loading.
- Fake progress with a timer.
