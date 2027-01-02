# Human decisions and stops

A gate is a planned decision about a plan, reason or result.
Cursor returns and failure analysis are separate actions.

A stage can request a human decision when a required check is unavailable. A reply
to the arbiter clarifies how to proceed. Completing the check requires evidence or
a gate decision supported by the route.

## Let the arbiter decide

Open **Settings → Automation → Arbiter** and choose a model.
These settings apply across the server, including tasks already waiting for a decision.
Each review uses the selected executor's quota.

1. Enable **Review pipeline stops automatically** to get a proposal when a stage fails.
   By default, you choose whether to apply it.
2. To continue without confirmation, also enable **Apply the decision and resume the pipeline**.
   The arbiter can repeat a check with the same parameters or return to a stage with
   instructions for the fix. Subsequent stages will run again.
3. Separately, enable **Decide at scheduled gates**. The arbiter checks the plan, cause
   or report against the task and approves it or requests changes with an explanation.
   Choose a model that supports text analysis without tools. This setting works even with stop reviews off.
   If the route asks which stage to revisit after rejection, enable the first two
   switches as well to delegate that choice.
4. Leave **Allow automatic publishing** off to approve finished work yourself before
   publication. The first three switches delegate stop reviews, document reviews and
   requests for changes. Turn on the fourth switch to let the arbiter start publishing
   as well. Depending on the route, this can push branches, open a PR, merge changes
   or post a comment on the task.
5. Confirm the actions and select **Apply**.

Without publishing permission, the arbiter leaves decisions that could lead to publishing
before the next gate to you. If the **Result** tab recommends acceptance, check the report
and select **Accept** or **Reject**. A retry that could start publishing remains a proposal
in the stop review. Turning on publishing later will not apply a previous gate recommendation.
This setting only controls the arbiter. It does not add gates to a route or cancel publishing
you already started.

If you enable automatic application after the first automatic review, the arbiter
checks the current stop again and makes a fresh decision. The earlier proposal stays
in the history. Requesting diagnostics still allows this review. If you have sent a
message, cancelled the review or retried it manually, the decision stays with you.

The arbiter can return work **up to twice to each stage** in one attempt. For example,
after two readiness retries it can still send the task back to implementation.
If the readiness check passes but acceptance immediately sends the task back to
that check again, the arbiter investigates the acceptance failure. It will not
repeat the same readiness check automatically at this stop.

The arbiter can correct an invalid response once and run recommended diagnostics once
for the same stop. If fields are missing or unexpected, the server tells the arbiter
which fields it needs. Each turn uses quota. While the footer says **Automatic decision**,
no action is required. If the review fails again, select **Retry analysis**. You decide
whether to apply the result of a manual retry.

You stay in control of reviews you started manually. The arbiter leaves manually stopped
runs on hold. If a question requires your input, the document changes during review or
the answer is ambiguous, open the task to decide. You also need to decide if all
suitable stages have reached their retry limits. The arbiter can reject work
up to twice at each scheduled gate per attempt.
See **Arbiter decisions** for the history.

## Before you begin

Open the current attempt and affected node. Read its document and decisions already made by the arbiter.

## What to do

1. Accept or Reject at the gate. Rejection requires describing what needs improvement.
2. Answer node questions individually so each response is tied to its finding.
3. Explain a Go here return to an agent node. The selected stage's agent receives that text.
   For a command node, leave the field empty.
4. For a failure, open Arbiter in the node dialog for stop analysis.
   Result keeps the stage content, stop reason and Go here without analysis.
   Questions and diagnostics do not restart a stage; use a proposal's separate action or your own instruction.
5. Before applying, check the target and results that will be recalculated.
   If a decision saved but launch failed, retry only launch.
6. On the **Arbiter** tab, select **Stop arbiter** next to the analysis status and
   confirm. This is available during analysis. Existing messages remain and you can retry separately.
   **Resume** first stops an active arbiter and then starts the pipeline.

For a stopped check, apply the arbiter's proposal to rerun the command node with the same
parameters. If the engine rejects the return, read the reason in the conversation.
If a profile check rejects an agent's submission, its reason appears in the stop card
and stage log. The engine passes the attempt’s pinned route version to the check.
If the fix required an engine update, [rebind the attempt](pipelines.md) first,
then retry the rejected stage through the arbiter or Go here. If you stop the pipeline
while the check itself is running, **Resume** starts that node again.

If the executor reports an environment failure, open Result. The card shows the failure
time and blocking findings from this run even when the stage log has no separate stop
entry. If the test environment is running, check whether the stage executor can reach it.
On Linux, commands run by Codex in `state-only` mode in an isolated attempt have no
network access. Browser access is controlled separately. These restrictions still apply
when you retry with the same settings. Fix the issue and select Return here on the relevant stage.

If a browser check requires a temporary record, the arbiter should consider whether
the executor can identify it, delete it and read the list again. If cleanup is
uncertain, prepare a test example or clarify how to remove the record first.
Before retrying, check what the previous run left behind. The arbiter does not
delete records.

A new stop at the same stage can receive a separate automatic review immediately.
If the review cannot start, the card shows the reason for the delay and the earliest
retry time. After a setup failure, the arbiter tries again in 30 seconds. If the
same issue persists, the delay gradually increases to five minutes.

Open **Arbiter** for a failure or **Result** at a scheduled gate. At a gate, the reason
for the delay and the next retry time appear beside the document. You can still accept or
reject the result at the bottom of the card.

- To skip the delay, select **Auto-review now** and confirm.
  Your automatic decision settings still apply. If the arbiter is busy, it finishes its current review first.
  At a gate, the permission for scheduled decisions alone lets the arbiter review the document.
- If the engine did not confirm support for automatic decisions and you have already
  updated the server, select **Rebind engine** and confirm. The attempt keeps its stages
  and results. The arbiter immediately checks whether it can proceed on the current engine.
- Choose **Manually** to decide for yourself whether to apply the result.
  If a model call fails, automatic calls to that provider pause for five minutes.

If the arbiter is waiting for your decision, open the conversation and answer its question.

While the arbiter is reviewing a stop or applying a decision, you can open the technical
details without restarting the stage. Wait for the result before taking manual action.

When a skipped stage stops the pipeline, the card shows the stage name and any explanation
the executor provided. For older attempts, a comment on the card may belong to a previous run.
GrigDesk labels that comment and keeps it out of the arbiter’s review. A confirmed skip
that stops the pipeline is eligible for automatic review. Skips that let the pipeline
continue do not trigger a review. A missing screenshot alone does not mean there is no report.

Retrying publication alone keeps the existing acceptance decision. Returning to a review
that resets the acceptance gate requires a new decision. Check what was already published
before retrying. Automatic publication still requires separate permission.

When retries run out without a submission, the card shows the stage and the saved reason.
For new attempts, it shows how many launches exited with code 0 without an accepted
`stage-result`. Codex receives the submission command on every launch. A message
saying the work is ready does not complete the stage.

When the engine confirms that an agent stage ran out of retries, open Arbiter
and select Start analysis. To start reviews automatically, enable Settings →
Automation → Review pipeline stops automatically. Each review uses executor quota.
To return without a review, open Result → Return here.
Ask the agent to check the saved files and submit the outcome with `stage-result`.
Find earlier conversations under Arbiter decisions.

The node Log shows a reason for each launch. Claude, Codex, DeepSeek, GLM and Kimi support reason recognition.
Quota failures show an exhausted-quota message or provider explanation; GLM distinguishes insufficient balance or package.
The same reason appears in stop analysis. Wait for quota recovery or select an available executor before retrying.
Completed attempts receive explanations from saved logs when available.
Unknown failures show the original provider message when extractable.
For new failure formats, the log shows the executor's last diagnostic message.
Missing reasons explicitly say so and show an exit code; unavailable logs are marked separately.
A diagnostic message does not mean completed work will automatically repeat.

## Confirming a decision in the Qt client

In **Pipeline**, open a task under **Awaiting you**. Read the current stage document.
Choose **Accept** or **Reject** at the bottom of the card. At the acceptance gate on a wide
screen, the button reads **Accept result**. Check the task number and stage in the confirmation
dialog. You can describe what to revise when rejecting. If the scouting stage asks
questions, select **Answer**. The form keeps the numbering of individual answers.

Before saving your decision, the server checks the plan, diagnosis or report against
the version you opened. If the text changed, the server leaves the decision pending.
Refresh the task and read the document again. Response compression does not affect this check.

For a stopped task, open the **Arbiter** tab with the scales icon when available.
The stage and cause appear at the top. Expand **Technical details** to read the original
error. Viewing the stop does not start analysis. Select **Start analysis** or read an
existing proposal. You can ask a question in **Discussion**.

Before applying a decision manually, check the target stage and the steps that will reset.
Select **Review and apply** below the proposal, or **Apply** at the bottom on a phone,
then confirm. **My instruction** is available for agents. You can retry a command with its
original parameters. Once the arbiter starts applying a decision you can no longer stop it.

To return manually, choose a previous stage and select **Return here** when available.
Past discussions are read-only.

If the stage changes during confirmation, copy any text you need, close the dialog and
review the new result. If the decision was saved but the run failed to restart, select
**Resume**. If the environment check failed, restore the environment first. You only
need to resume the run once the arbiter's decision is saved. If the connection drops,
refresh the task and check whether it recorded your decision before trying again.

## Decisions through an agent

An agent runs `pipeline gate` and `pipeline arbiter-apply` only on the person's explicit instruction.
Discussion with the arbiter and diagnosis do not authorize a transition or restart.
The agent reads `stall.arbiterRetry` for a failure or `arbiterGate.arbiterRetry` for a gate
in `pipeline graph`. When `canRetryNow` is true, the agent can use `pipeline arbiter-retry <task>`
with `expectedMobile` from `pipeline state` and the selected field's `until` value as
`retryUntil`. This preserves automatic decisions. The `pipeline arbiter-start` command
starts a manual review.
For a command node, omit `comment` from the `pipeline goto` JSON or pass an empty string.
An approve comment is not sent to the stage agent: use rejection or a separate return with full instructions.
If the decision is saved but resume fails, read the current state and retry only resume.

## Result

A human explicitly accepts the result or sends rework to the required stage.
Decision history stays with the attempt.

## Limits and recovery

On macOS, if you see a message about unfinished cleanup, request another stop for that attempt.
Once cleanup is confirmed, return to the question and submit your answer.

Resume may restore an already verified result after write failure without rerunning the agent.
Human questions and comments remain; Resume does not answer them.
Go here with an explanation reruns a stage.
Readiness repair, when provided by the route, has a limited budget; repeated clicks do not reset it.
Old attempts keep their own route until an explicit change.
Text entered with acceptance is not sent to the agent: record caveats in the task or request rework.
In loops, acceptance feedback goes to the lead.

## Related articles

[Pipelines](pipelines.md) · [Tasks](tasks.md) · [Routes](routes.md)
