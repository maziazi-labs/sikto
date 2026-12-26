# DESIGN.md: Sikto

Status: final, approved by the maintainer on 26 December 2026. The source is `design/app.figcraft`. This page uses token names only; values live in `design/tokens.json`.

## 1. Direction

Sikto is where a person decides whether an AI agent may change production. A judge must understand it in one minute; a developer must be able to work in it.

One idea carries the product: **three slabs**. What the agent saw, what production says now, what the agent wants. They sit joined in a row. When production changes, its slab **slips out of line**. That slip is the conflict. It opens the Start page and it is the conflict dialog.

The slabs are used on every page, but each screen has only **one large slab group**. Start, the conflict dialog, Docs and Audit share the same three equal columns.

- Dark only, on neutral graphite, for every page and for `sikto demo`. The surface has no hue, because hue carries meaning here.
- Platform: TanStack Start, React 19, Tailwind v4 `@theme`. Shared components live in `packages/ui` and also run in the offline CLI.
- Type: IBM Plex Sans, and IBM Plex Mono for ids, hashes and raw field paths only. Self-hosted.

## 2. Tokens and when to use them

- `surface.canvas`, `surface.raised`: Page, then dialogs and fields. Lists sit on the page, not in cards.
- `line.hairline`, `line.control`: Dividers use hairline. Anything a person can operate uses control.
- `ink.primary`: Titles, values, the primary button, the "seen" slab, finished steps.
- `ink.body`, `ink.muted`: Sentences, then metadata.
- `ink.on-slab`: Text on any solid slab or primary button.
- `role.agent`: What the agent wants. New values and the focus ring.
- `role.production`: What production says now. Drift, conflict, the production page.
- `role.permanent`: Cannot be undone, or failed. Nothing else.

- Colour appears as solid slabs or as plain coloured text. No tinted pills.
- A colour always comes with a word. `role.permanent` also uses a diagonal hatch, because it is the closest pair to `role.production` for colour-blind readers.
- Finished is `ink.primary` with a check. There is no green.
- Simulated is `ink.muted` with a dashed `line.control` edge.

Text: `text.body` on Start, `text.review` on Review, never below `text.support`. Technical detail moves into "Plan details" instead of shrinking.

## 3. Screens and components

- **Start** `/`: headline, three slabs edge to edge, one line on what happens without Sikto, one primary button. Then a real piece of Review, then the two cases. No feature cards, testimonials or logos.
- **Review** `/review`: the frame of a GitHub pull request, so developers know it already. Title with its number, state, "billing-agent wants to merge 4 steps into production", tabs for Changes and Plan details, the step list on the left, the selected step on the right, and a merge box that stays at the bottom. The first step that cannot be undone is selected first. The step title shows once, in the list; the panel shows the action name.
- **Guide**: a slim strip with four steps above the title. A visitor can hide it. It goes away when the merge ends.
- **Edit and leave out**: always at the top right of the selected step. Saving makes a new plan version.
- **Demo controls** and the **pull request list**: small panels that open from the title row, or from the bottom on a phone. Closed by default.
- **Hedra**: a normal pull request in the same layout. The key field sits inside Demo controls. No special screen.
- **Conflict**: a dialog that covers the page below the header, with the three large slabs and one choice under each.
- **Production** `/production/$sessionId`: a `role.production` column, or a band on a phone. The visitor is now the other person.
- **Audit** `/audit`: three lanes, Agent, Reviewer and Sikto, in time order. A phone shows one list and writes who acted. Hashes are mono.
- **Docs** `/docs`: page navigation on the left, code with the important lines marked. Commands run from a clone until the npm package is published.
- **After the submission**: recovery pull request, workspace sign-in, page not found.

Components:

- **Button:** Primary, secondary, danger. At least 44 px tall. One primary per view.
- **Hold button:** Only for a pull request with a step that cannot be undone. Others use a click.
- **Slabs:** Seen, now, wants. In line, or slipped.
- **Step row:** One numbered step with its system and new value. States: waiting, running, done, failed, left out, not run, production changed.
- **Point of no return:** A hatched line inside the step list.
- **Merge message:** The state in one line, and what happens next in another.
- **Audit entry:** Sky for the agent, bone for the reviewer, `surface.hover` for Sikto. A red outline for an entry that does not match.

Responsive: at phone width the slabs stack and production slips sideways, the selected step opens in place inside the list, the merge box sticks to the bottom, and the conflict dialog fills the screen. Phone frames in the design file show the full page height; the merge box is fixed in the product. Tablets keep the row of slabs. Each data view has default, loading, empty and error states.

## 4. Motion

Motion answers one question: what just changed? It plays once and never loops, and nothing moves on scroll.

- `[MOT-01]` Press: `duration.press`. Own CSS.
- `[MOT-02]` The production slab slips and its value rolls: `duration.slip`. Slip is our own; NumberFlow for digits, MIT.
- `[MOT-03]` Hold to approve: `duration.hold`, linear. Idea: Emil Kowalski, hold to delete.
- `[MOT-04]` The merge runs down the step list: real step status. Idea: Magic UI, Animated Beam, MIT.
- `[MOT-05]` Conflict dialog enters: `duration.base`. Motion, MIT.
- `[MOT-06]` Approve becomes Merging, then Merged: `duration.base`. Torph, MIT, optional.

With reduced motion, movement is removed and every state stays readable. A keyboard user presses twice instead of holding.

## 5. Words

- Write "Pull request", not "Business PR" or "change set".
- Write "Production changed", not "Drift detected" or "CAS conflict".
- Write "Cannot be undone", not "Tier 3 irreversible outbox".
- Write "Changes", not "Semantic diff".
- Write "When the agent looked", not "Snapshot".

The Start headline is "Your agent is about to refund the same $99 twice." The line below it is "Without Sikto: the plan changes, then the refund fails." Never claim that $198 is paid out: Stripe rejects a second full refund. `planHash`, `staged://` handles, tiers and dependencies appear only under "Plan details". The interface is in English.

## 6. What came from where

One idea per source. The layout, words, colours and code are our own.

- Review page frame: GitHub pull requests. Split of list and panel: HyperUI support inbox (MIT).
- Edit a step: assistant-ui, reviewable diff.
- Hedra cost: assistant-ui, cost meter. The total first, the calculation below.
- Failed step: AI Elements, test results. The error sits in the step that failed.
- Audit: assistant-ui and Primer timelines.
- Docs: Starlight navigation, HyperUI marked code lines.

## 7. Never

- Copy the page layout of one existing site as a whole. Review uses the order of a GitHub pull request, not its look.
- Copy code from React Bits or Animate UI: the Commons Clause forbids redistributing it, and `packages/ui` is redistributed.
- Use gradients, glow, blur, purple, green, or emoji as icons.
- Use a raw colour, or a Tailwind palette class, in a component.
- Show the same step in two places.
- Show an empty message while data is still loading.
- Fake progress with a timer.
