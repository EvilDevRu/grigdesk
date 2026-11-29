package state

import (
	"bytes"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed schema/usage-document.schema.json
var usageSchema []byte

var loadUsageContract = sync.OnceValues(func() (lifecycleContract, error) {
	return parseLifecycleContract(usageSchema)
})

type UsageCitation struct {
	DocumentHash, RunID, CheckpointHash string
	Provider, Dialect, Scope            string
}

// MirrorRunUsage обновляет только диагностическую витрину в удержанном каталоге.
func MirrorRunUsage(run *os.Root, raw []byte) error {
	return publishFile(run, "meta.env", raw, ownerMode, true)
}

// ReadParentUsage подтверждает полную метрику predecessor и её checkpoint.
// Ссылка на произвольный provider-writable output не считается доказательством.
func (s Store) ReadParentUsage(task, id, filename string, cite UsageCitation) (map[string]any, error) {
	if filename == "" || filename == "." || filepath.Base(filename) != filename ||
		!digestPattern.MatchString(cite.DocumentHash) || !digestPattern.MatchString(cite.CheckpointHash) ||
		cite.RunID == "" || cite.Provider == "" || cite.Dialect == "" || cite.Scope == "" ||
		len(cite.Scope) > 512 || strings.ContainsAny(cite.Scope, "\x00\r\n") {
		return nil, fmt.Errorf("usage: неверная ссылка predecessor")
	}
	dir, err := s.openLifecycle(task, id, false, false)
	if err != nil {
		return nil, err
	}
	defer dir.close()
	if err := ensurePrivateDirectory(dir.root, "usage", false); err != nil {
		return nil, err
	}
	raw, err := readTrusted(dir.root, filepath.Join("usage", filename), metadataBytes, ownerMode)
	if err != nil {
		return nil, err
	}
	if digestOf(raw) != cite.DocumentHash {
		return nil, fmt.Errorf("usage: SHA predecessor не совпадает")
	}
	return checkedUsage(raw, cite)
}

// checkedUsage проверяет метаданные и точный reusable checkpoint.
// Неполные документы доступны диагностике, но не этому пути возобновления.
func checkedUsage(raw []byte, cite UsageCitation) (record, error) {
	value, err := decodeUsage(raw)
	if err != nil {
		return nil, err
	}
	checkpoint := objectField(value, "terminalCounterCheckpoint")
	if value["runId"] != cite.RunID || value["provider"] != cite.Provider ||
		value["normalizerDialect"] != cite.Dialect || value["observedProviderScope"] != cite.Scope ||
		value["completeness"] != "complete" || value["resumeEligible"] != true ||
		checkpoint["checkpointHash"] != cite.CheckpointHash || checkpoint["counterScope"] != cite.Scope ||
		checkpoint["resumeEligible"] != true {
		return nil, fmt.Errorf("usage: checkpoint predecessor не соответствует закреплению")
	}
	return checkpoint, nil
}

// PublishUsage фиксирует документы только в каталоге lifecycle этой попытки.
// Производственная обвязка передаёт уже нормализованный результат удержанного FD.
func (s Store) PublishUsage(task, id, filename string, raw []byte) error {
	if filename == "" || filename == "." || filepath.Base(filename) != filename || len(raw) > metadataBytes {
		return fmt.Errorf("usage: неверное имя или размер")
	}
	value, err := decodeUsage(raw)
	if err != nil {
		return err
	}
	if value["taskId"] != "t"+task || value["attemptId"] != id || filename != stringField(value, "runId")+".json" {
		return fmt.Errorf("usage: документ принадлежит другой попытке")
	}
	dir, err := s.openLifecycle(task, id, true, false)
	if err != nil {
		return err
	}
	defer dir.close()
	if err := ensurePrivateDirectory(dir.root, "usage", false); err != nil {
		return err
	}
	return publishLifecycleBytes(dir.root, filepath.Join("usage", filename), raw, ownerMode)
}

// ReconcileUsage связывает уже опубликованный документ с доказанным завершением
// запуска. Вызывающий держит lock оркестратора этой попытки.
func (s Store) ReconcileUsage(task, id string) error {
	dir, err := s.openLifecycle(task, id, true, false)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer dir.close()
	ledger, err := loadLifecycle(dir.root, dir.identity)
	if err != nil {
		return err
	}
	if len(ledger.torn) != 0 {
		return ErrLifecycleIncomplete
	}
	type group struct {
		start, finish LifecycleEvent
		conflict      bool
	}
	type runKey struct {
		id    string
		epoch any
	}
	groups := make(map[runKey]group)
	for _, event := range ledger.events {
		key := runKey{stringField(event.Data, "runId"), event.Data["epoch"]}
		if key.id == "" {
			continue
		}
		run := groups[key]
		switch event.Data["kind"] {
		case "runner_started":
			run.conflict = run.conflict || run.start.Hash != ""
			run.start = event
		case "runner_finished":
			run.conflict = run.conflict || run.finish.Hash != ""
			run.finish = event
		case "runner_abandoned", "runner_usage_recorded", "runner_usage_reconciled":
			run.conflict = true
		}
		groups[key] = run
	}
	// Append в порядке закрытия, сохраняя исходную цепочку и порядок при retry.
	for _, event := range ledger.events {
		if event.Data["kind"] != "runner_finished" {
			continue
		}
		key := runKey{stringField(event.Data, "runId"), event.Data["epoch"]}
		run := groups[key]
		if run.conflict || run.start.Hash == "" || run.start.Data["spanId"] != event.Data["spanId"] {
			continue
		}
		if !runIDPattern.MatchString(key.id) || key.id == "." || key.id == ".." {
			continue
		}
		raw, err := readTrusted(dir.root, filepath.Join("usage", key.id+".json"), metadataBytes, ownerMode)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		doc, err := decodeUsage(raw)
		if err != nil || !usageMatchesRun(doc, run.start.Data, event.Data) {
			continue
		}
		draft := reconciledUsageDraft(event, doc, raw)
		if _, err := ledger.append(dir.root, draft, lifecycleDefaultTarget); err != nil {
			return err
		}
		ledger, err = loadLifecycle(dir.root, dir.identity)
		if err != nil {
			return err
		}
	}
	return nil
}

func usageMatchesRun(doc, started, finished record) bool {
	for _, key := range []string{"taskId", "attemptId", "nodeVisitId", "nodeExecutionId", "dispatchId", "runId", "epoch"} {
		if doc[key] != started[key] || doc[key] != finished[key] {
			return false
		}
	}
	start := objectField(started, "details")
	end := objectField(finished, "details")
	return doc["provider"] == start["provider"] && doc["providerSessionMode"] == start["providerSessionMode"] &&
		end["processSessionQuiesced"] == true && doc["observedAt"] == end["quiescedAt"]
}

func reconciledUsageDraft(finished LifecycleEvent, doc record, raw []byte) record {
	const utcMilliseconds = "2006-01-02T15:04:05.000Z"
	draft := lifecycleDraft(finished.Data)
	hash := digestOf(raw)
	draft["eventId"] = "ev_" + digestOf([]byte("runner_usage_reconciled:" + finished.Hash + ":" + hash))[:32]
	draft["kind"], draft["spanId"], draft["writerVersion"] = "runner_usage_reconciled", nil, "factory-go"
	draft["at"] = time.Now().UTC().Format(utcMilliseconds)
	draft["details"] = record{
		"documentSha256": hash, "documentSizeBytes": wireNumber(int64(len(raw))),
		"source": doc["source"], "completeness": doc["completeness"], "resumeEligible": doc["resumeEligible"],
		"checkpointHash": objectField(doc, "terminalCounterCheckpoint")["checkpointHash"],
		"coverage": record{"linkCoverage": "reconciled", "acceptedSegmentCount": wireNumber(int64(len(arrayField(doc, "usageSegments")))),
			"rejectedSampleCount": wireNumber(0), "diagnosticCodes": doc["diagnostics"]},
		"reasonCode": "crash_gap", "observedAt": doc["observedAt"], "runnerFinishedEventHash": finished.Hash,
	}
	return draft
}

// decodeUsage сверяет байты общего analytics codec, включая буквальный Unicode
// и заключительный LF. Stage checksum использует другое представление строк.
func decodeUsage(raw []byte) (record, error) {
	value, err := parseLifecycleRecord(raw, metadataBytes)
	if err != nil {
		return nil, err
	}
	encoded, err := lifecycleBytes(value, metadataBytes-1)
	if err != nil || !bytes.Equal(raw, append(encoded, '\n')) {
		return nil, fmt.Errorf("usage: документ не является каноническим JSON")
	}
	schema, err := loadUsageContract()
	if err != nil || !schema.matches(value, schema.schema) {
		return nil, fmt.Errorf("usage: документ не соответствует схеме")
	}
	return value, nil
}
