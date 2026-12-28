# Where every screen gets its data

This maps the design to the code on `main` (ac74872), so a mockup value can be replaced by live data. The values in the design were recorded by running the real Convex functions for both cases, on 26 Dec 2026. The Hedra case was opened with `runHedraAgent` without a key. The wallet conflict was recorded again after #82: $20.00, $1.50 and $3.32, as drawn. The billing steps are those of `sandbox:seedScenario`; F8 lists what differs when Mastra opens the case.

- **Live:** a field that exists today.
- **Rule:** worked out from live fields in the web app. No backend change.
- **Missing:** needs the change listed under "To build".

## One screen, one route

- **Start** on `/`. Issue: #75. Data: none. Fixed text and numbers of the case.
- **Review, every state** on `/review`. Issue: #75, #76. Data: `changeSets:listBySession`, `changeSets:getBundle`.
- **Conflict** on `/review`, dialog. Issue: #77. Data: `conflictJson` in the bundle.
- **Production** on `/production/$sessionId`. Issue: #78. Data: `sandboxProduction:getForSession`.
- **Audit** on `/audit`. Issue: #78. Data: `auditEntries` and `approvals` in the bundle.
- **Docs, phone menu** on `/docs`. Issue: #78, #75. Data: none.
- **Recovery** on `/review`. Issue: #76. Hedra belongs to the submission, the polish of the billing one comes after. Data: a pull request with kind `RECOVERY`.
- **Sign in, your account** on `/sign-in` and `/account`. Issue: #92, then #85 turns it on. Data: the WorkOS session.

## Pull request header and list

- **Title:** `title`. For `RECOVERY`: "Recovery: " and the title of `parentChangeSetId`. (Live and rule)
- **#1, #2, #3:** Position in the session list, oldest `createdAt` first. (Rule)
- **Who wants to merge:** `agentId`. The billing case shows `billing-ops-agent`, the id of the Mastra agent (#93). For `REVERT` and `RECOVERY`: "sikto". (Live and rule)
- **production:** `targetEnvironment`. `sandbox` reads "production" next to the Simulated badge. (Rule)
- **Plan v1:** `revision`. Each edit, leave out or put back adds one. (Live)
- **4 steps:** Steps with `omitted` false. The list needs `stepCount`. (Missing in the list, F2)
- **State:** `OPEN` Open, `CONFLICT` Production changed, `COMMITTING` Merging, `MERGED` Merged, `PARTIAL_FAILED` Step failed, `REJECTED` Closed. (Live)
- **Plan details:** `planHash` (first 16 characters), `symbolicHandle`, `reversibilityTier`, `dependsOnStepKeys`. (Live)

## Steps

- **Step title, system, short value:** A presenter keyed on `connector` and `action` (`step-copy.ts`, #76). Unknown actions show the raw name. (Rule)
- **Step number:** Digits in `stepKey`, so a recovery still says step 3. (Rule)
- **Red line:** Before the first step whose `reversibilityTier` is `IRREVERSIBLE_OUTBOX`. (Rule)
- **Old and new lines:** `semanticDiffJson`: `path`, `before`, `after`. Money is in cents. `updatedAt` is not shown. (Live)
- **To, subject, prompt:** `argsJson`. (Live)
- **{refund ID from step 3}:** `{{step_3.id}}` in `argsJson`. After the merge: `productionResourceId` of step 3. (Rule)
- **Lines of an undo:** The parent step in `revertsStepKey`, with before and after swapped. (Rule)
- **Waiting, Running, Done, Failed, Not run:** `STAGED`, `DISPATCHING`, `SUCCEEDED`, `FAILED` or `AMBIGUOUS`, `SKIPPED`. `omitted` reads Left out. (Live)
- **Error message, Sentry link:** `errorSummary`, `sentryEventId` with `buildSentryIssueUrl`. (Live)

## The three values

- **When the agent looked:** `watchedValuesJson` in `readSnapshots`, else `before`. (Live, F3)
- **Production now:** Before the merge: the matching record from `sandboxProduction:getForSession`, else `before`. After `SUCCEEDED`: `after`. (Rule, F5)
- **The agent wants:** `after`. (Live)
- **Conflict:** `conflictJson.entries`: `snapshotValue`, `productionValue`, `plannedValue`. The money field gets the slabs, other fields one line each. (Live, F6)

- **Hedra wallet:** `wallet.balanceUsd`, record `hedra / wallet / hedra_wallet` in `sandboxProduction`, $20.00 at the start, $1.50 after the teammate spends it. The demo campaign costs $1.67. `runHedraAgent` without a key saves the read snapshot. (Live)

## What each button calls

- **Open the Hedra campaign:** `runHedraAgent`, which works without a key (F1). It stages three steps that do not wait for each other.
- **Open the billing incident:** `runBillingAgent` with `stageWithMastra`. If it fails or is rate limited: `sandbox:seedScenario` with `double-billing`. (Missing, #93)
- **Save step:** `changeSets:editStepInline`. Fields come from `EMAIL_EDITABLE_FIELDS` and `HEDRA_EDITABLE_FIELDS` in `@sikto/registry`.
- **Leave out, Put it back:** `changeSets:toggleOmitStep` for each step (F4).
- **Hold to approve, Approve:** `commitDagState:approveAndLock`. It returns `CONFLICT` when production changed.
- **Leave it out, Run the agent again (conflict):** `changeSets:resolveConflict` with `DROP_STEP` or `RERUN_AGENT`.
- **Force apply:** Nothing. `resolveConflict` refuses it for everyone, admins too, so the button is off and the page says why.
- **Undo steps 1, 2:** `recovery:synthesizeRevertPr`.
- **Check with Stripe, Check with Hedra:** `recovery:reconcileStep` on the first pull request, `RUN_RECONCILE_CHECK`.
- **It went through, It was made:** The same, `CONFIRM_ALREADY_APPLIED`. The recovery closes.
- **It did not go through, It was not made:** The same, `CONFIRM_NOT_APPLIED_RETRY`.
- **Leave out (recovery):** The same, `SKIP_STEP`. The recovery closes.
- **Make the refund fail, Make the voice-over fail:** `changeSets:setSimulatedFailureStep` with `step_3` of the open pull request. (Live for both)
- **Save to production:** `sandboxProduction:updateField`, once for each changed field.
- **Run agent again, Reset demo:** `runBillingAgent`. Reset makes a new `demoSessionId`.
- **Hedra price:** With a key: `hedra:estimate`. Without: `HEDRA_FIXTURE_PRICE_SOURCE` in the registry.
- **Cost of a step, cost of the plan:** Worked out in the web app from `argsJson` and the price source. The plan is the sum of the steps that are not left out. (Rule)
- **Hedra with a key:** `approveAndLock` with `deferExecution`, then `hedra:executeApproved`. The result is `outputUrl`.

## Who approves

- **Sign in, or a name, in the header:** The WorkOS session (`useSiktoAuth`). Hidden when WorkOS is not configured. The name never goes to Convex.
- **You approve as a visitor, You approve as {name}:** `useConvexAuth().isAuthenticated`, then the name from the session. (Rule)
- **Approved by, in Audit:** `approvals[].actorId`. Today it is always `sandbox:<session>`, because sandbox mode ignores the identity. (Missing, #92)
- **Role:** `approvals[].actorRole`: `approver` or `admin` for a signed-in person. (Missing, #92)
- **Continue with WorkOS:** `/api/auth/sign-in` with `returnPathname`, so the person comes back to the page they left. The page after it belongs to WorkOS and is only a stand-in here.

## Audit

One row for each audit entry. Convex stores `eventType`, `entryHash`, `prevEntryHash` and `timestamp`, not which step ran.

- `STAGED`: Opened pull request. Lane: Agent. For an undo: Reviewer.
- `EDITED`: Left out, put back or edited a step. The step is in `jti` of the `EDIT` approval with the same `revision` order. Lane: Reviewer.
- `CONFLICT`: Stopped, production had changed. Lane: Sikto.
- `CONFLICT_RESOLVED`: Left out the refund. Lane: Reviewer.
- `APPROVED`: Approved the plan. Person and signature are in `approvals`. Lane: Reviewer.
- `STEP_SUCCEEDED`: The next step that ran, in `orderIndex` order. Lane: Sikto.
- `STEP_FAILED`, `COMMIT_FAILED`, `RECOVERY_SPAWNED`: The refund did not finish, Stopped the merge, Opened a recovery. Lane: Sikto.
- `RECONCILED`: From `reconciliationStatus` of the step. Lane: Reviewer or Sikto.
- `MERGED`: Merged. Lane: Sikto.

A step that was left out has no entry when the merge runs. A record that fails comes from `verifyAuditChain`: `brokenAt` is the red row.

## To build

**In the web app**

- **F1** (#75) No screen calls `runHedraAgent`. Start opens the case it was asked for. The numbers follow the order in which the pull requests were made; the design shows billing as #1.
- **F2** (#75) `listBySession` has no step count. Read the bundle of each row, or return `stepCount`.
- **F3** (#76, #78) `getChangeSet` in the transport drops `readSnapshots` and `approvals`. Keep them.
- **F4** (#76) Convex refuses to leave out a step that others wait for. Leave out the last step first, and put the first step back first. If only the waiting step comes back, the merge skips it and still says merged.
- **F5** (#76) A merge does not change `sandboxProduction`. After the merge, use the step result, not that table.
- **F6** (#77) When only the status changed, Convex also returns the amount with "(hash mismatch)" as its value. Hide that row.
- **F7** (#78) `/audit` reads demo data stored in the browser. Read the bundle instead.
- **F8** (#93) The plan that Mastra stages is not the seeded one: steps 2 and 3 do not wait for step 1, and the email carries `refund_reference` instead of `{{step_3.id}}`. Read both from the data. Pass the title of the seeded case to the run.

**In Convex**

- **Wallet** (#82, done) The planned value in the conflict is the cost of the plan. After one job is left out, the others can run. With a key, the simulated wallet is not used.
- **Identity** (#92) In sandbox mode, store the WorkOS user id of a signed-in person on the approval.
- **Error text** For a Hedra step `errorSummary` reads `hedra.hedra.audio.generate`, because the action name already holds the connector. The design shows it as it is today.
- **B1** (#83, done) `approveAndLock` refuses a recovery while the step is still `PENDING_RECONCILE`. The design keeps Approve off until the step is settled.
- **B2** No function returns the public key. `approvalPublicKeyHex` can work it out from the signing key. "Record verified in your browser" can check the hash links today, but not the signature.

## Left out on purpose

- The production page shows one record: the charge, or the Hedra wallet. The subscription and the invoice exist in `sandboxProduction`, but the demo does not need them.
- Edit is drawn for the video: quality, count and prompt. The same form serves the image and the voice-over. Model and duration can be edited in the data too.
- Team workspaces with their own pull requests. Signing in puts a name on the approval; it does not open other data.
- The seed `hedra-campaign` with five videos stays in the code but no screen uses it.
