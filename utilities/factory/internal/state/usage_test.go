package state

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func TestPublishUsageMatchesAnalyticsCanonicalBytes(t *testing.T) {
	fixture := seedHistoricalAttempt(t)
	seedHistoricalLifecycle(t, fixture)

	object, err := decodeRecord([]byte(`{
		"schemaVersion":1,"nodeVisitId":"nv_00000000000000000000000000000000",
		"nodeExecutionId":"ne_00000000000000000000000000000000",
		"dispatchId":"d_00000000000000000000000000000000","runId":"usage-run","epoch":1,
		"provider":"codex","requestedModel":null,"resolvedModel":"fixture\u2028model",
		"source":"unavailable","completeness":"missing","observedAt":"2026-11-29T11:00:00.000Z",
		"extractorVersion":"v1","normalizerDialect":"codex-jsonl-v1","normalizerVersion":"v1",
		"sourceFingerprint":{"dev":"1","ino":"2","size":"0","mtimeNs":"1","rawFsyncCompleted":true},
		"providerSessionMode":"fresh","requestedProviderScope":null,"observedProviderScope":null,
		"parentUsageRef":null,"terminalCounterCheckpoint":null,"lastObservedCounter":null,"resumeEligible":false,
		"usageSamples":[],"usageSegments":[],"providerReportedCost":null,"providerRootResult":null,
		"tokenSummary":{"uncachedInput":"0","output":"0","cacheRead":"0","cacheWrite5m":"0",
			"cacheWrite1h":"0","cacheWriteUnknown":"0"},"diagnostics":[]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	object["taskId"], object["attemptId"] = "t51", fixture.active
	fingerprint := objectField(object, "sourceFingerprint")
	fingerprint["sha256"], fingerprint["finalFstatHash"] = strings.Repeat("a", 64), strings.Repeat("b", 64)
	stageBytes, err := compactRecord(object)
	if err != nil {
		t.Fatal(err)
	}
	canonical := bytes.ReplaceAll(stageBytes, []byte(`\u2028`), []byte("\u2028"))
	const name = "usage-run.json"
	for range 2 {
		if err := fixture.store.PublishUsage("51", fixture.active, name, canonical); err != nil {
			t.Fatal(err)
		}
	}
	if err := fixture.store.PublishUsage("51", fixture.active, name, stageBytes); err == nil {
		t.Fatal("принято экранирование stage вместо буквального Unicode analytics")
	}
	conflict := bytes.ReplaceAll(canonical, []byte("fixture"), []byte("changed"))
	if err := fixture.store.PublishUsage("51", fixture.active, name, conflict); !errors.Is(err, ErrConflict) {
		t.Fatalf("замена неизменяемого документа: %v", err)
	}
}
