package cli

import (
	"strings"
	"testing"
)

// TestStatusResultArgsRejectsUnknownFlag доказывает, что флаг на месте результата
// назван по имени: раньше --outcome молча становился значением и отходил от движка
// нечитаемым «неверный результат», и агент тратил на это заходы.
func TestStatusResultArgsRejectsUnknownFlag(t *testing.T) {
	_, err := statusResultArgs([]string{"--outcome", "done"})
	if err == nil || !strings.Contains(err.Error(), "--outcome") || !strings.Contains(err.Error(), "позиционным") {
		t.Fatalf("ожидали точное имя флага и подсказку о позиционном результате, получили %v", err)
	}
}

// TestStatusResultArgsPositionalResult охраняет штатную форму: результат — первое
// слово после identity, остаток — комментарий агента.
func TestStatusResultArgsPositionalResult(t *testing.T) {
	submission, err := statusResultArgs([]string{"done", "план", "готов"})
	if err != nil || submission.Result != "done" || submission.Comment != "план готов" {
		t.Fatalf("ожидали done с комментарием, получили %+v (%v)", submission, err)
	}
	submission, err = statusResultArgs([]string{"failed", "--failure-owner", "human", "--finding", "p1=вопрос"})
	if err != nil || submission.Result != "failed" {
		t.Fatalf("ожидали failed с находкой, получили %+v (%v)", submission, err)
	}
	if _, err := statusResultArgs(nil); err == nil {
		t.Fatal("без результата команда обязана отказать")
	}
}
