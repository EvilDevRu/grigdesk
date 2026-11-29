package engine

import (
	"encoding/json"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/runner"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

// traceRunner связывает события разных эпох с одним dispatch визита.
func (e execution) traceRunner(visit commandVisit, request *runner.DispatchRequest) {
	dispatch := lifeID("d")
	request.RecordRestart = e.restartLifecycle(visit, dispatch)
	request.Usage = &runner.UsageAudit{
		Visit: visit.visit, Execution: visit.execution, Dispatch: dispatch,
		Append: func(id state.RunIdentity, kind, span string, at time.Time, details map[string]any) (string, error) {
			event := e.lifeDraft(visit, kind, span, details)
			event["at"], event["dispatchId"], event["nodeExecutionId"] = at.UTC().Format(lifecycleTime), dispatch, visit.execution
			event["runId"], event["epoch"] = id.ID, id.Epoch
			return e.appendLifeDraft(event)
		},
	}
}

// restartLifecycle привязывает переходы к уже записанному визиту и точному запуску.
// Стабильный eventId и время приёма позволяют подтвердить повтор до отмены дерева.
func (e execution) restartLifecycle(
	visit commandVisit, dispatch string,
) func(state.RunIdentity, state.StageRunnerRestart, bool) error {
	return func(id state.RunIdentity, restart state.StageRunnerRestart, consumed bool) error {
		raw, err := json.Marshal(restart)
		if err != nil {
			return err
		}
		digest := lifecycleDigest(string(raw))
		details := map[string]any{
			"requestId": "rs_" + lifecycleDigest(restart.RequestID)[:32], "sourceRunId": id.ID,
			"sourceEpoch": id.Epoch, "targetProvider": restart.Primary, "requestRecordSha256": digest,
		}
		kind, at := "runner_switch_requested", restart.At
		if consumed {
			kind, at = "runner_switch_consumed", time.Now().UTC().Format(lifecycleTime)
			details["consumeEvidenceSha256"] = lifecycleDigest("owned-tree-closed:" + digest)
		}
		event := e.lifeDraft(visit, kind, "", details)
		event["eventId"] = "ev_" + lifecycleDigest(kind + ":" + id.Attempt + ":" + digest)[:32]
		event["at"], event["dispatchId"], event["nodeExecutionId"] = at, dispatch, visit.execution
		event["runId"], event["epoch"] = id.ID, id.Epoch
		return e.writeLifeDraft(event)
	}
}
