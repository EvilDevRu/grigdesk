package route

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestPlanChecks проверяет явные запросы плана, включая недоступный узел.
// Обычный текст и старый профиль без документа не требуют новых полей.
func TestPlanChecks(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "t71.plan.md")
	const allowed = "BUILD/write AUDIT/audit-tests BROWSER/browser BROWSER/offline"
	if err := ValidatePlanChecks(dir, "71", "PLAN", allowed); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		plan string
		want string
	}{
		{"Аудит и план без декларации", ""},
		{"<!-- grigdesk-check: AUDIT audit-tests -->\r\n<!-- grigdesk-check: BROWSER offline -->", ""},
		{"<!-- grigdesk-check: AUDIT browser -->", "AUDIT"},
		{"<!-- grigdesk-check: AUDIT docker -->", "docker"},
		{"<!-- grigdesk-check: FUTURE write -->", "FUTURE"},
		{"<!-- grigdesk-check: BROWSER visibility -->", "visibility"},
		{"<!-- grigdesk-check: BUILD write -->\n<!-- grigdesk-check: BUILD browser -->", "browser"},
		{"<!-- grigdesk-check: BUILD -->", "формат"},
		{"<!-- grigdesk-check: BUILD write", "формат"},
	} {
		if err := os.WriteFile(path, []byte(test.plan), 0600); err != nil {
			t.Fatal(err)
		}
		err := ValidatePlanChecks(dir, "71", "PLAN", allowed)
		if (test.want == "") != (err == nil) || err != nil && !strings.Contains(err.Error(), test.want) {
			t.Fatalf("план %q, ожидается %q, получено %v", test.plan, test.want, err)
		}
	}
}

// TestPlanChecksRejectLink ограничивает чтение обычным файлом текущего задания.
// Имя документа фиксировано, внешняя ссылка исключена даже внутри папки состояния.
func TestPlanChecksRejectLink(t *testing.T) {
	dir := t.TempDir()
	other := filepath.Join(dir, "other")
	if err := os.WriteFile(other, []byte("plan"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, filepath.Join(dir, "t71.plan.md")); err != nil {
		t.Skip(err)
	}
	if err := ValidatePlanChecks(dir, "71", "SKEPTIC", "AUDIT/audit-tests"); err == nil {
		t.Fatal("прочитан чужой документ")
	}
}

// TestDiagnosisChecks отделяет диагноз от предыдущего плана той же задачи.
// Обычный браузер и управление сетью не обещают наблюдения за запросами.
func TestDiagnosisChecks(t *testing.T) {
	dir := t.TempDir()
	const allowed = "BROWSER/browser BROWSER/offline"
	text := "Доказательство выхода\n<!-- grigdesk-check: BROWSER request-log -->"
	if err := os.WriteFile(filepath.Join(dir, "t71.diag.md"), []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	for _, stage := range []string{"PLAN", "SKEPTIC", "REPRO"} {
		if err := ValidatePlanChecks(dir, "71", stage, allowed); err != nil {
			t.Fatal(err)
		}
	}
	err := ValidatePlanChecks(dir, "71", "DIAGNOSE", allowed)
	const missing = "диагноз, строка 2: BROWSER не может выполнить request-log"
	if err == nil || !strings.Contains(err.Error(), missing) {
		t.Fatalf("пропущена недоступная возможность: %v", err)
	}
	if err := ValidatePlanChecks(dir, "71", "DIAGNOSE", allowed+" BROWSER/request-log"); err != nil {
		t.Fatal(err)
	}
}
