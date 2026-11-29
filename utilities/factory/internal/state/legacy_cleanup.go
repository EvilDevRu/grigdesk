package state

import (
	"encoding/json"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
)

var legacyCleanupTransaction = regexp.MustCompile(`^v2-([a-f0-9]{32})-s[0-9]+$`)

// PendingLegacyCleanup читает квитанцию Stop, которая может пережить active.env.
// Неполная квитанция другой попытки или повреждённая запись останавливает чтение.
func (s Store) PendingLegacyCleanup(a Attempt) (bool, error) {
	if !taskPattern.MatchString(a.Task) || !attemptPattern.MatchString(a.ID) {
		return false, fmt.Errorf("финализация требует точную попытку")
	}
	root, err := openControl(s.ControlDir, false)
	if err != nil {
		return false, err
	}
	defer root.Close()
	const directory = "transaction-finalization"
	if err := ensurePrivateDirectory(root, directory, false); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	raw, err := readTrusted(root, filepath.Join(directory, "t"+a.Task+".json"), 16384, ownerMode)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	row, err := decodeRecord(raw)
	owner, phase := stringField(row, "attempt"), stringField(row, "phase")
	tx := legacyCleanupTransaction.FindStringSubmatch(stringField(row, "txid"))
	if err != nil || !jsontext.Value(raw).IsValid() ||
		!exactFields(row, "format", "task", "attempt", "txid", "baseline", "scope", "phase") ||
		row["format"] != json.Number("1") || row["task"] != a.Task || len(tx) != 2 ||
		owner != "a_"+tx[1] || !digestPattern.MatchString(stringField(row, "baseline")) ||
		!digestPattern.MatchString(stringField(row, "scope")) {
		return false, fmt.Errorf("повреждена квитанция финализации Stop")
	}
	if phase == "synced" {
		return false, nil
	}
	if owner != a.ID || (phase != "pending" && phase != "restored") {
		return false, fmt.Errorf("квитанция финализации Stop не соответствует попытке")
	}
	return true, nil
}
