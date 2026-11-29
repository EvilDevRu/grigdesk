package state

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// PendingRuntimeMigration замечает опубликованный intent до прямой мутации.
// Учитывается только точная попытка из приватного control tree.
func (s Store) PendingRuntimeMigration(a Attempt) (bool, error) {
	if !taskPattern.MatchString(a.Task) || !attemptPattern.MatchString(a.ID) {
		return false, fmt.Errorf("проверка привязки требует точную попытку")
	}
	root, err := openControl(s.ControlDir, false)
	if err != nil {
		return false, err
	}
	defer root.Close()
	const intents = "runtime-migration-intents"
	task := filepath.Join(intents, "t"+a.Task)
	for _, directory := range []string{intents, task} {
		if err := ensurePrivateDirectory(root, directory, false); err != nil {
			return false, withoutMissingIntent(err)
		}
	}
	_, err = readTrusted(root, filepath.Join(task, a.ID+".json"), metadataBytes, ownerMode)
	return err == nil, withoutMissingIntent(err)
}

func withoutMissingIntent(err error) error {
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
