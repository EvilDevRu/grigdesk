package state

import (
	"fmt"
	"path/filepath"
)

// QueueRunnerHandoff оставляет одноразовый запрос хосту в control, вне доступной агенту проекции.
// Сохранённый курсор связывает продолжение с тем переходом, который действительно принял движок.
func (s Store) QueueRunnerHandoff(a Attempt, cursor StageSnapshot, stage, provider, transport string, pid int) error {
	if !taskPattern.MatchString(a.Task) || !attemptPattern.MatchString(a.ID) ||
		!runStagePattern.MatchString(stage) || !runnerProvider.MatchString(provider) || pid <= 0 ||
		!runnerNode.MatchString(cursor.CurrentNode) || !digestPattern.MatchString(cursor.HeadEventHash) ||
		cursor.State != "ready" || (transport != "detached" && transport != "systemd") {
		return fmt.Errorf("неверное назначение исполнителя для продолжения")
	}
	root, err := openControl(s.ControlDir, false)
	if err != nil {
		return err
	}
	defer root.Close()
	dir := "runner-handoffs"
	if err := ensurePrivateDirectory(root, dir, true); err != nil {
		return err
	}
	data, err := indentRecord(record{
		"attempt": a.ID, "profile": a.Profile, "node": cursor.CurrentNode,
		"head": cursor.HeadEventHash, "stage": stage, "provider": provider, "pid": pid,
		"transport": transport,
	})
	if err != nil {
		return err
	}
	return publishFile(root, filepath.Join(dir, "t"+a.Task+".json"), data, 0600, true)
}
