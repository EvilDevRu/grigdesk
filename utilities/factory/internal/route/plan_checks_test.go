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
	if err := ValidatePlanChecks(dir, "71", allowed); err != nil {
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
		err := ValidatePlanChecks(dir, "71", allowed)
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
	if err := ValidatePlanChecks(dir, "71", "AUDIT/audit-tests"); err == nil {
		t.Fatal("прочитан чужой документ")
	}
}
