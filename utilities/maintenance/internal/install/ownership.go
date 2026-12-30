package install

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"grigdesk.local/tools/utilities/internal/installation"
)

var errUnmanaged = errors.New("installation_unmanaged_file")

var jobID = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)

// Значение true обозначает каталог. Не разрешаем подмену штатного файла
// деревом произвольного содержания даже под ожидаемым именем.
type inventory map[string]bool

func (names inventory) add(file string) {
	names[file] = false
	for dir := filepath.Dir(file); !names[dir]; dir = filepath.Dir(dir) {
		names[dir] = true
	}
}

// Подписанные пути одинаковы в архиве и в рабочем поколении. Временная
// папка задания дополнительно содержит подкаталог control для команд.
func (names inventory) include(base string, manifest installation.Manifest, staged bool) {
	for role, artifact := range manifest.Artifacts {
		dir := base
		if role != "control" || staged {
			dir += "/" + role
		}
		for _, file := range artifact.Files {
			names.add(filepath.Join(dir, file.Path))
		}
	}
}

// Каталоги заданий узнаём по их сохранённым запросам. Одного похожего
// на UUID имени недостаточно, чтобы удалить вложенные файлы.
func (names inventory) requests(layout *installation.Layout) error {
	const folder = "update/requests"
	dir := filepath.Join(layout.Receipt.Root, folder)
	if err := installation.CheckParents(dir); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	names[folder] = true
	for _, entry := range entries {
		file := filepath.Join(folder, entry.Name())
		var job struct {
			ID, RequestID, InstallationID, ManifestDigest string
			Envelope                                      json.RawMessage
		}
		data, err := layout.ReadPrivate(file)
		if err != nil || json.Unmarshal(data, &job) != nil ||
			!jobID.MatchString(job.ID) || !jobID.MatchString(job.RequestID) ||
			entry.Name() != job.RequestID+".json" || job.InstallationID != layout.Receipt.InstallationID {
			return errUnmanaged
		}
		manifest, err := layout.VerifyEnvelope(job.Envelope)
		if err != nil || manifest.Digest != job.ManifestDigest {
			return errUnmanaged
		}
		names.add(file)
		names.include("update/"+job.ID, manifest, true)
	}
	return nil
}

// У завершённого перехода на Go остаются временная папка и изолированные
// прежние поколения. Их точные имена и состав записаны при переходе.
func (names inventory) legacy(layout *installation.Layout) error {
	state, err := readCutover(layout)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || state.Stage != "generation_active" {
		return errors.New("installation_busy")
	}
	stage := "update/" + state.StageDirectory
	names[stage+"/generations"] = true
	for _, file := range []string{"installation.json", "bin/grigdesk-server", "update/maintenance.json"} {
		names.add(stage + "/" + file)
	}
	for _, old := range state.Legacy {
		base := filepath.Join("update/go-cutover", state.TargetVersion, old.Version)
		for file, proof := range old.Files {
			if !filepath.IsLocal(file) {
				return errUnmanaged
			}
			path := filepath.Join(base, file)
			if proof.SHA256 == "directory" {
				names[path] = true
			} else {
				names.add(path)
			}
		}
		names["update/go-cutover"] = true
		names[filepath.Dir(base)] = true
	}
	return nil
}

// Только штатные служебные папки и файлы из подписанных описей принадлежат
// программе. Наличие чужого файла блокирует замену корня до любых удалений.
func checkProgram(layout *installation.Layout) error {
	root := layout.Receipt.Root
	names := inventory{".": true, "generations": true}
	for _, file := range []string{"bin/grigdesk-server", "current.json", "installation.json", registrationPath} {
		names.add(file)
	}
	for _, file := range []string{
		"maintenance", "maintenance.json", "go-cutover.json", "check.json", "job.json",
		"prepare-process.json", "worker-process.json", "server-process.json", "server.log",
		"server-boot.json", "server-drain.json", "desktop-boot.json", "worker.json", "handoff.json",
		"installation.install-lock/owner.json",
	} {
		names.add("update/" + file)
	}
	if err := names.requests(layout); err != nil {
		return err
	}
	if err := names.legacy(layout); err != nil {
		return err
	}
	entries, err := os.ReadDir(filepath.Join(root, "generations"))
	if err != nil {
		return err
	}
	for _, entry := range entries {
		base := "generations/" + entry.Name()
		manifest, err := layout.Manifest(base, "control")
		if err != nil {
			return err
		}
		names.add(base + "/release.json")
		names.include(base, manifest, false)
	}

	return filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		relative, err := filepath.Rel(root, path)
		directory, known := names[relative]
		if err != nil || !known || directory != entry.IsDir() || !directory && !entry.Type().IsRegular() {
			return errUnmanaged
		}
		return nil
	})
}

func containsPath(folder, path string) bool {
	return folder == path || strings.HasPrefix(path, folder+"/")
}

// Домашнюю папку, общие каталоги и пересекающиеся корни никогда не удаляем.
// Даже подтверждённый путь должен вести в тот же физический профиль.
func purgeTargets(receipt installation.Receipt, record registration) ([]string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	data, profile := receipt.DataHome, receipt.UserData
	if containsPath(data, profile) || containsPath(profile, data) {
		return nil, errors.New("installation_profiles_overlap")
	}
	var targets []string
	for _, item := range []struct {
		path string
		id   installation.Identity
	}{{data, record.Data}, {profile, record.Profile}} {
		// После смены состава запись о прежней папке нужна при возврате
		// компонента. Пока он выключен, его данные остаются у пользователя.
		if item.path == data && receipt.Mode == "remote" || item.path == profile && receipt.Mode == "server" {
			continue
		}
		if installation.CheckParents(item.path) != nil {
			return nil, errors.New("installation_profile_not_owned")
		}
		info, err := os.Lstat(item.path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || !ownedProfile(info) || item.id.Ino == 0 || installation.FileIdentity(info) != item.id {
			return nil, errors.New("installation_profile_not_owned")
		}
		for _, reserved := range []string{
			home, receipt.Root, record.BinDir, record.AppsDir, record.UnitDir, record.Descriptor,
			filepath.Join(home, ".config"), filepath.Join(home, ".local"), filepath.Join(home, ".cache"),
			filepath.Join(home, "Documents"), filepath.Join(home, "Desktop"), filepath.Join(home, "Downloads"),
		} {
			if containsPath(item.path, reserved) {
				return nil, errors.New("installation_profile_not_owned")
			}
		}
		targets = append(targets, item.path)
	}
	return targets, nil
}

// RemoveAll не раскрывает ссылки, но заходит на вложенные файловые системы.
// Отклоняем и отдельные точки монтирования, и bind внутри удаляемых папок.
func checkMounts(paths []string) error {
	data, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return err
	}
	unescape := strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)
	for line := range strings.SplitSeq(strings.TrimSpace(string(data)), "\n") {
		fields := strings.SplitN(line, " ", 6)
		if len(fields) != 6 {
			return errors.New("installation_mount_unknown")
		}
		for _, path := range paths {
			if containsPath(path, unescape.Replace(fields[4])) {
				return errors.New("installation_nested_mount")
			}
		}
	}
	return nil
}
