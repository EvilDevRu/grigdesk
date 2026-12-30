package route

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// TestStandEnvMachineContract проверяет каждый отказ на уровне полной машины.
// Тот же валидатор принимает старый бандл, пустую карту и точные границы лимитов.
func TestStandEnvMachineContract(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "routes")
	pins := publishFixture(t, dir)
	reader, err := NewBundleReader(dir, "demo-profile")
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := reader.ReadRoute("debug", pins.RouteHash)
	if err != nil {
		t.Fatal(err)
	}
	entries := make(object)
	for index := range 16 {
		entries[fmt.Sprintf("K%d", index)] = ""
	}
	atLimit := object{
		"A": strings.Repeat("🚀", 200), "B": strings.Repeat("🚀", 200),
		"C": strings.Repeat("x", 200), "D": strings.Repeat("x", 200), "E": strings.Repeat("x", 43),
	}
	for _, env := range []object{{}, entries, atLimit, {"SB_LIGHT": "1", "EMPTY": ""}} {
		bundle.Machine["stand_env"] = env
		if _, err := validateMachine(bundle, "demo-profile", "debug", "route", false); err != nil {
			t.Fatal(err)
		}
	}
	entries["EXTRA"] = ""
	atLimit["E"] = strings.Repeat("x", 44)
	cases := []struct {
		name string
		env  any
		want string
	}{
		{"factory", object{"FACTORY_REQUIRE_NEW_SANDBOX": "0"}, "зарезервированное"},
		{"state", object{"STATE_DIR": "/tmp"}, "зарезервированное"},
		{"profile", object{"PROFILE_PATH": "/tmp"}, "зарезервированное"},
		{"grigdesk", object{"GRIGDESK_HOME": "/tmp"}, "зарезервированное"},
		{"shell", object{"BASH_ENV": "/tmp"}, "зарезервированное"},
		{"invalid_key", object{"BAD-key": "1"}, "недопустимое имя"},
		{"long_key", object{strings.Repeat("A", 65): ""}, "недопустимое имя"},
		{"nested", object{"NESTED": object{"KEY": "1"}}, "нужна строка"},
		{"number", object{"NUMBER": json.Number("1")}, "нужна строка"},
		{"null", nil, "нужен объект"},
		{"array", []any{}, "нужен объект"},
		{"long_value", object{"LONG": strings.Repeat("я", 201)}, "до 200 символов"},
		{"newline", object{"LINE": "строка\nстрока"}, "без переносов"},
		{"nul", object{"NUL": "x\x00y"}, "без переносов и NUL"},
		{"entry_count", entries, "максимум 16"},
		{"size_utf8", atLimit, "превышает 2 КиБ"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			bundle.Machine["stand_env"] = test.env
			_, err := validateMachine(bundle, "demo-profile", "debug", "route", false)
			if err == nil || !strings.Contains(err.Error(), "machine.stand_env") ||
				!strings.Contains(err.Error(), test.want) {
				t.Fatalf("ожидался отказ %q, получено %v", test.want, err)
			}
		})
	}

	catalog, err := reader.ReadCatalog(pins.CatalogHash)
	if err != nil {
		t.Fatal(err)
	}
	bootstrap := catalog.Bootstrap
	bootstrap.Machine["stand_env"] = object{}
	if _, err := validateMachine(bootstrap, "demo-profile", "scout", "bootstrap", false); err == nil ||
		!strings.Contains(err.Error(), "stand_env") {
		t.Fatalf("bootstrap принял stand_env: %v", err)
	}
}

// Одобрение плана не заменяет заключение ревьюера или приёмку.
// Дефисы в начале комментария остаются текстом, а не дополнительными флагами.
func TestContextGateDecisions(t *testing.T) {
	var args []string
	for _, name := range contextRequired {
		args = append(args, "--"+name, "test")
	}
	args = append(args, "--plan-decision", "approved", "--cause-decision", "rejected",
		"--cause-comment=--acceptance-decision=approved")
	options, err := parseContextOptions(args)
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := options.decisions()
	if err != nil || decisions["plan"].(object)["status"] != "approved" ||
		decisions["cause"].(object)["status"] != "rejected" ||
		decisions["cause"].(object)["comment"] != "--acceptance-decision=approved" ||
		decisions["review"].(object)["status"] != "pending" ||
		decisions["acceptance"].(object)["status"] != "pending" {
		t.Fatalf("ошибка в контексте решений: %+v %v", decisions, err)
	}
}

func TestContextDeliveryStrategies(t *testing.T) {
	cases := map[string][]string{
		"commit": {"commit"}, "merge": {"commit", "merge"},
		"pull-request": {"commit", "push", "pull-request"},
	}
	for strategy, actions := range cases {
		t.Run(strategy, func(t *testing.T) {
			options := contextOptions{
				"delivery-strategy": {strategy}, "delivery-action": actions, "delivery-mode": {"publish"},
				"delivery-target": {"app=main"}, "source-branch": {"task-42"},
			}
			delivery, err := options.delivery([]string{"app"})
			if err != nil {
				t.Fatal(err)
			}
			if delivery["strategy"] != strategy || !slices.Equal(delivery["actions"].([]string), actions) {
				t.Fatalf("искажён контракт сдачи: %v", delivery)
			}

			options["delivery-action"] = append(slices.Clone(actions), "task-comment")
			if _, err := options.delivery([]string{"app"}); err == nil {
				t.Fatal("явная стратегия приняла лишнее право на комментарий")
			}
		})
	}
}

func TestBootstrapFindingFreshness(t *testing.T) {
	raw := `{
  "schema": 2,
  "open": [{
    "id":"valid-regex-route","sourceNode":"scout","owner":"build",
    "summary":"валидный regex возвращает 422","openedSequence":4,
    "lastSeenSequence":6,"status":"open","closedSequence":null,"source":{"phase":"route"}
  }],
  "closed": [],
  "deferred": [{
    "id":"valid-regex-route","sourceNode":"scout","owner":"build","summary":"Проверка целевой среды",
    "openedSequence":null,"lastSeenSequence":null,"closedSequence":null,"status":"deferred",
    "source":{
      "phase":"bootstrap","recordHash":"` + strings.Repeat("a", 64) + `","runId":"fixture-scout","epoch":1
    }
  }]
}`
	findings, err := parseFindings(raw, maxContextFile, 2000)
	if err != nil {
		t.Fatal(err)
	}

	bounded := boundLoopFindings(findings)
	deferred := arrayValue(bounded["deferred"])
	if bounded["schema"] != json.Number("2") || len(deferred) != 1 {
		t.Fatalf("неверная схема или deferred: %v", bounded)
	}
	record := objectValue(deferred[0])
	if objectValue(record["source"])["phase"] != "bootstrap" || record["openedSequence"] != nil {
		t.Fatalf("искажена проекция bootstrap: %v", record)
	}
	if freshness := findingFreshness("deferred", record); freshness != [3]int{0, 0, 0} {
		t.Fatalf("ключ свежести для bootstrap: %v", freshness)
	}
}

func TestHistoricalMachineRetainsProductFailureRewind(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "routes")
	pins := publishFixture(t, dir)
	reader, err := NewBundleReader(dir, "demo-profile")
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := reader.ReadRoute("debug", pins.RouteHash)
	if err != nil {
		t.Fatal(err)
	}
	check := findNode(bundle.Machine, "check")
	check["executor"] = "agent"
	delete(check, "commandId")
	check["prompt"] = object{
		"blocks": []any{object{"file": "prompts/check.base.md"}}, "requiredContext": []any{"task"},
	}
	bundle.Prompts["prompts/check.base.md"] = "Проверь результат."
	objectValue(check["retry"])["productFailure"] = json.Number("1")
	objectValue(check["on"])["failed"] = object{"rewind": "instrument", "reset": []any{"instrument", "check"}}

	if _, err := validateMachine(bundle, "demo-profile", "debug", "route", true); err != nil {
		t.Fatalf("историческая машина должна читаться: %v", err)
	}
	if _, err := validateMachine(bundle, "demo-profile", "debug", "route", false); err == nil ||
		!strings.Contains(err.Error(), "retry.productFailure") {
		t.Fatalf("новый черновик должен отклонить двойной повтор: %v", err)
	}
}
