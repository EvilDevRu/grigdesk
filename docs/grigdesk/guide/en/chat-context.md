# Conversation memory and context

The context indicator shows the last reliable measurement of model working memory.
Current-turn output and account balance are separate indicators.

## Before you begin

The executor supplies usage and window size. A missing fresh measurement does not mean zero usage.

## In GrigDesk Qt

- Click Context in the message field or choose Compact context in the chat menu.
  If the executor lists `/compact` as available, selecting it opens the same confirmation.
  Review the quota warning and confirm. The dialog closes immediately.
  With animations enabled, the ring spins until compaction finishes.
- Right-click or press and hold the indicator for details. The percentage shows the
  share of the working threshold in use. Below it you can see the threshold, model
  window, and total input and output. “≈” marks an estimate.
- For a full reset, select Reset memory in the details and confirm. Messages remain
  visible. Both operations require an active session and an idle agent.
- Wait for a new measurement after compaction. Summaries can lose details.

When DeepSeek, GLM or Qwen supports `/compact` in the current session, the agent continues
in that session after compaction. Otherwise the server requests a summary for a new session.
If the command fails after starting, the server does not retry compaction automatically.

## What to do in the web interface

1. Open the session-context tooltip and check the source and freshness.
2. Near the working threshold, click the indicator and confirm compaction.
   Native compact preserves the session; other executors start fresh memory with a summary.
3. Wait for a new measurement. The old size is not the summary's size.
4. To reset memory fully, Alt-click the control and confirm. Visible messages remain.
5. A different executor starts with clean memory. Before changing working folder, choose whether to carry a summary.

## Result

Memory is freed using the confirmed method. The live turn status separately shows activity,
elapsed time and output usage when supplied by the executor.

## Limits and recovery

The percentage uses a working threshold that can be smaller than the advertised context window.
Automatic compaction requires executor support. “—”, an unknown window or a previous turn's measurement
cannot give an exact current percentage. Summaries can lose details; record important decisions in project materials.

## Related articles

[Working folder](chat-workdir.md) · [Conversations](chats.md) · [Usage forecasts](usage-forecast.md)
