package state

import (
	"encoding/json"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var legacyChannelPattern = regexp.MustCompile(`^c_[a-f0-9]{32}$`)
var legacyChannelVisit = regexp.MustCompile(`^(?:b|nv)_[a-f0-9]{32,64}$`)

// PendingLegacyProfileChannel проверяет оставшиеся записи исторического Darwin
// broker. Вызывающий удерживает общий с прежним движком lock оркестратора.
func (s Store) PendingLegacyProfileChannel(a Attempt) (bool, error) {
	if !taskPattern.MatchString(a.Task) || !attemptPattern.MatchString(a.ID) {
		return false, fmt.Errorf("канал профиля требует точную попытку")
	}
	root, err := openControl(s.ControlDir, false)
	if err != nil {
		return false, err
	}
	defer root.Close()
	parent := filepath.Join("profile-channels", "t"+a.Task)
	if err := ensurePrivateDirectory(root, parent, false); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	active, _, err := readLegacyChannelRecord(root, filepath.Join(parent, "active.json"))
	if err != nil {
		return false, err
	}
	entries, err := fs.ReadDir(root.FS(), parent)
	if err != nil {
		return false, err
	}
	var pending string
	for _, entry := range entries {
		name := entry.Name()
		if name == "active.json" || strings.HasPrefix(name, ".checkpoint.") {
			continue
		}
		if !legacyChannelPattern.MatchString(name) {
			return false, fmt.Errorf("неверное имя поколения канала профиля")
		}
		dir := filepath.Join(parent, name)
		if err := ensurePrivateDirectory(root, dir, false); err != nil {
			return false, err
		}
		owner, digest, closed, err := legacyChannelClosure(root, dir, a.Task, name)
		if err != nil {
			return false, err
		}
		selected := active["channel"] == name
		if owner == "" || closed && !selected {
			continue
		}
		if pending != "" || owner != a.ID {
			return false, fmt.Errorf("изменилось владение каналом профиля")
		}
		if active != nil && (!selected || !exactFields(active, "format", "task", "attempt", "channel", "intentSHA256") ||
			active["task"] != a.Task || active["attempt"] != owner || active["intentSHA256"] != digest) {
			return false, fmt.Errorf("повреждён указатель канала профиля")
		}
		pending = name
	}
	if active != nil && pending == "" {
		return false, fmt.Errorf("отсутствует намерение активного канала профиля")
	}
	return pending != "", nil
}

func legacyChannelClosure(root *os.Root, dir, task, channel string) (owner, digest string, confirmed bool, err error) {
	intent, digest, err := readLegacyChannelRecord(root, filepath.Join(dir, "intent.json"))
	if err != nil {
		return "", "", false, err
	}
	closed, closedHash, err := readLegacyChannelRecord(root, filepath.Join(dir, "closed.json"))
	if err != nil {
		return "", "", false, err
	}
	proof, _, err := readLegacyChannelRecord(root, filepath.Join(dir, "closed-confirmed.json"))
	if err != nil {
		return "", "", false, err
	}
	broker, _, err := readLegacyChannelRecord(root, filepath.Join(dir, "broker.json"))
	if err != nil {
		return "", "", false, err
	}
	if intent == nil {
		if closed != nil || proof != nil || broker != nil {
			return "", "", false, fmt.Errorf("отсутствует намерение канала профиля")
		}
		return "", "", false, nil
	}
	owner = stringField(intent, "attempt")
	if intent["channel"] != channel || intent["task"] != task || !attemptPattern.MatchString(owner) ||
		!legacyChannelVisit.MatchString(stringField(intent, "visit")) {
		return "", "", false, fmt.Errorf("неверная попытка или визит канала профиля")
	}
	if proof == nil {
		return owner, digest, false, nil
	}
	if closed["phase"] != "closed" || closed["channel"] != channel || closed["intentSHA256"] != digest ||
		!exactFields(proof, "format", "channel", "intentSHA256", "closedSHA256") || proof["channel"] != channel ||
		proof["intentSHA256"] != digest || proof["closedSHA256"] != closedHash {
		return "", "", false, fmt.Errorf("повреждено подтверждение закрытия канала профиля")
	}
	return owner, digest, true, nil
}

func readLegacyChannelRecord(root *os.Root, file string) (record, string, error) {
	raw, err := readTrusted(root, file, 65536, ownerMode)
	if errors.Is(err, os.ErrNotExist) {
		return nil, "", nil
	}
	if err != nil {
		return nil, "", err
	}
	value, err := decodeRecord(raw)
	if err != nil || !jsontext.Value(raw).IsValid() || value["format"] != json.Number("1") {
		return nil, "", fmt.Errorf("повреждена запись канала профиля")
	}
	return value, digestOf(raw), nil
}
