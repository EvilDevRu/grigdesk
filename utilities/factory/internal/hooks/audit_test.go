package hooks

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestAuditSuite принимает от профиля ровно одно имя с пояснением.
// Отсутствие хука и пустой ответ сохраняют старый аудит без повтора.
func TestAuditSuite(t *testing.T) {
	root := fixtureWorkingDirectory(t)
	for _, test := range []struct {
		body    string
		id      string
		invalid bool
	}{
		{"", "", false},
		{"return 0", "", false},
		{"return 1", "", true},
		{"printf 'local-tests\\tТолько серверные тесты\\n'", "local-tests", false},
		{"printf '../bad\\tОбход\\n'", "", true},
		{"printf 'tests\\tA\\nother\\tB\\n'", "", true},
		{"printf 'tests\\t\\n'", "", true},
		{"printf 'tests\\tA\\tB\\n'", "", true},
	} {
		script := ""
		if test.body != "" {
			script = "profile_route_audit_tests() {\n" +
				"  [[ \"$#:$1:$2:$3:$4:$5\" == 5:71:feature:audit:AUDIT:describe ]] || return 66\n" +
				test.body + "\n}"
		}
		inv := fixtureInvocation(t, root, script, nil)
		suite, err := DescribeAuditTests(t.Context(), inv, "71", "feature")
		if (err != nil) != test.invalid || suite.ID != test.id {
			t.Fatalf("объявление %q дало %+v, %v", test.body, suite, err)
		}
	}
}

// TestAuditTestsVerdict проверяет отдельный вход без доступа к произвольной команде.
// Повреждённый ответ профиля нельзя принять как зелёный прогон.
func TestAuditTestsVerdict(t *testing.T) {
	root := fixtureWorkingDirectory(t)
	path := filepath.Join(root, "context.json")
	if err := os.WriteFile(path, []byte("{}"), 0400); err != nil {
		t.Fatal(err)
	}
	script := `
profile_route_command() { exit 83; }
profile_route_audit_tests() {
  [[ "$#:$1:$2:$3:$4:$5:$6" == 7:71:feature:audit:AUDIT:run:local-tests ]] || return 93
  [[ "$7" == "$TEST_ROOT/context.json" ]] || return 94
  printf '%s\n' "$REPLY_JSON"
}
`
	green := `{"schema":1,"outcome":"done","comment":"suite","failureOwner":null,"findings":[]}`
	input := CommandInput{
		Task: "71", Route: "feature", Node: "audit", RunKey: "AUDIT", CommandID: "local-tests", ContextFile: path,
	}
	for _, reply := range []string{green, "{}", green + green, strings.Repeat("x", 66000)} {
		inv := fixtureInvocation(t, root, script, []string{"REPLY_JSON=" + reply})
		verdict, rc, err := RunAuditTests(t.Context(), inv, input)
		if reply == green && (rc != 0 || err != nil || verdict.Outcome != "done") {
			t.Fatalf("нет результата: %+v, rc=%d, %v", verdict, rc, err)
		}
		if reply != green && (rc != 78 || err == nil) {
			t.Fatalf("профиль передал некорректный ответ: rc=%d, %v", rc, err)
		}
	}
	inv := fixtureInvocation(t, root, script, []string{"REPLY_JSON=" + green})
	input.Node = "build"
	if _, rc, err := RunAuditTests(t.Context(), inv, input); rc != 78 || err == nil {
		t.Fatalf("вызов вне аудита: rc=%d, %v", rc, err)
	}
}

// TestStageTests проверяет мост профильных тестов агентского этапа. Описание сверяет
// имя набора с профилем, запуск идёт только в выделенный хук с проверенными аргументами.
// Чужой ключ узла или другое имя набора не превращают вызов в команду доставки или аудит.
func TestStageTests(t *testing.T) {
	root := fixtureWorkingDirectory(t)
	path := filepath.Join(root, "context.json")
	if err := os.WriteFile(path, []byte("{}"), 0400); err != nil {
		t.Fatal(err)
	}
	script := `
profile_route_command() { exit 83; }
profile_route_audit_tests() { exit 84; }
profile_route_stage_tests() {
  if [[ "$5" == describe ]]; then
    [[ "$#:$1:$2:$3:$4:$6" == 6:71:feature:my_check:MY_CHECK:form-cases ]] || return 93
    if [[ "$SUITE_ID" != form-cases ]]; then
      printf 'other\tДругой набор\n'
      return
    fi
    printf 'form-cases\tКонтракт формы\n'
    return
  fi
  [[ "$5:$#:$1:$2:$3:$4:$6" == run:7:71:feature:my_check:MY_CHECK:form-cases ]] || return 94
  [[ "$7" == "$TEST_ROOT/context.json" ]] || return 95
  printf '%s\n' "$REPLY_JSON"
}
`
	green := `{"schema":1,"outcome":"done","comment":"suite","failureOwner":null,"findings":[]}`
	input := CommandInput{
		Task: "71", Route: "feature", Node: "my_check", RunKey: "MY_CHECK", CommandID: "form-cases", ContextFile: path,
	}
	inv := fixtureInvocation(t, root, script, []string{"SUITE_ID=form-cases", "REPLY_JSON=" + green})
	suite, err := DescribeStageTests(t.Context(), inv, input)
	if err != nil || suite.ID != "form-cases" || suite.Description != "Контракт формы" {
		t.Fatalf("нет описания набора: %+v %v", suite, err)
	}

	// Подтверждение имени набора выполняет движок до запуска: сам мост принимает
	// только выделенный хук и проверенные аргументы, поэтому чужое имя отсекает describe.
	other := fixtureInvocation(t, root, script, []string{"SUITE_ID=other", "REPLY_JSON=" + green})
	if suite, err = DescribeStageTests(t.Context(), other, input); err == nil || suite.ID != "" {
		t.Fatalf("чужой набор подтверждён: %+v %v", suite, err)
	}

	for _, reply := range []string{green, "{}", green + green} {
		inv = fixtureInvocation(t, root, script, []string{"SUITE_ID=form-cases", "REPLY_JSON=" + reply})
		verdict, rc, err := RunStageTests(t.Context(), inv, input)
		if reply == green && (rc != 0 || err != nil || verdict.Outcome != "done") {
			t.Fatalf("нет результата: %+v, rc=%d, %v", verdict, rc, err)
		}
		if reply != green && (rc != 78 || err == nil) {
			t.Fatalf("профиль передал некорректный ответ: rc=%d, %v", rc, err)
		}
	}

	wrong := input
	wrong.Node = "build"
	if _, rc, err := RunStageTests(t.Context(), inv, wrong); rc != 78 || err == nil {
		t.Fatalf("ключ не соответствует узлу: rc=%d, %v", rc, err)
	}
}
