package install

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	"grigdesk.local/tools/utilities/internal/installation"
)

const registrationPath = "registration.json"

// Квитанция installation.json имеет закрытый формат. Дополнительная запись
// сохраняет нестандартные пути и физические папки, созданные установщиком.
type registration struct {
	InstallationID string                `json:"installationId"`
	BinDir         string                `json:"binDir"`
	AppsDir        string                `json:"appsDir"`
	UnitDir        string                `json:"unitDir"`
	Descriptor     string                `json:"descriptor"`
	Data           installation.Identity `json:"data"`
	Profile        installation.Identity `json:"profile"`
}

// В Linux отдельное окно не создаёт папку местного сервера и наоборот.
// При добавлении компонента его папку готовим тем же способом, что при установке.
func ensureProfiles(options Options) error {
	folders := []string{options.DataHome, options.UserData}
	if runtime.GOOS == "linux" {
		switch options.Mode {
		case "server":
			folders = folders[:1]
		case "remote":
			folders = folders[1:]
		}
	}
	for _, folder := range folders {
		if err := installation.CheckParents(folder); err != nil {
			return err
		}
		if err := os.MkdirAll(folder, 0o700); err != nil {
			return err
		}
	}
	return nil
}

func ownedProfile(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(stat.Uid) == os.Getuid() && info.IsDir() && info.Mode().Perm()&0o022 == 0
}

// Для произвольной непустой папки нет доказательства, что она принадлежит
// приложению. Из прежних установок узнаём только штатные профили GrigDesk.
func profileIdentity(path string, server bool) installation.Identity {
	if installation.CheckParents(path) != nil {
		return installation.Identity{}
	}
	info, err := os.Lstat(path)
	if err != nil || !ownedProfile(info) {
		return installation.Identity{}
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return installation.Identity{}
	}
	if len(entries) == 0 {
		return installation.FileIdentity(info)
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return installation.Identity{}
	}
	if server && path == filepath.Join(home, ".grigdesk") {
		for _, entry := range entries {
			if entry.IsDir() && (entry.Name() == "state" || entry.Name() == "chats") {
				return installation.FileIdentity(info)
			}
		}
	}
	config, err := os.UserConfigDir()
	if !server && err == nil && path == filepath.Join(config, "GrigDesk") {
		for _, entry := range entries {
			if entry.Name() == "qt" && entry.IsDir() || entry.Name() == "computers.json" && entry.Type().IsRegular() {
				return installation.FileIdentity(info)
			}
		}
	}
	return installation.Identity{}
}

// Запоминаем профиль при первой публикации. Последующие действия не получают
// права на очистку подменённого каталога вследствие переустановки.
func newRegistration(options Options, receipt installation.Receipt) registration {
	record := registration{
		InstallationID: receipt.InstallationID,
		BinDir:         options.BinDir,
		AppsDir:        options.AppsDir,
		UnitDir:        options.UnitDir,
		Descriptor:     descriptorPath(),
	}
	if options.Action == "uninstall" || options.Action == "update" {
		return record
	}
	if receipt.Mode != "remote" {
		record.Data = profileIdentity(receipt.DataHome, true)
	}
	if receipt.Mode != "server" {
		record.Profile = profileIdentity(receipt.UserData, false)
	}
	return record
}

// Расположение ярлыков берём из отдельной приватной записи. Старые установщики
// не сохраняли эти пути, поэтому для них нужны исходные флаги и окружение.
func registeredPaths(layout *installation.Layout, options Options) (registration, error) {
	data, err := layout.ReadPrivate(registrationPath)
	if errors.Is(err, os.ErrNotExist) {
		record := newRegistration(options, layout.Receipt)
		// Ранние версии не хранили пути ярлыков. Без подтверждения по штатной
		// команде можно было бы оставить старые ярлыки в другом каталоге.
		if options.Action != "update" {
			file := filepath.Join(record.BinDir, "grigdesk-ctl")
			proof, err := installation.ProveFile(file)
			if err != nil || proof.SHA256 != installation.Hash(launcher(options.Root, "ctl")) {
				return registration{}, errors.New("installation_registration_missing")
			}
		}
		return record, nil
	}

	var record registration
	if err != nil || json.Unmarshal(data, &record) != nil ||
		record.InstallationID != layout.Receipt.InstallationID ||
		!strings.HasSuffix(record.Descriptor, "/grigdesk/desktop/runtime.json") {
		return registration{}, errors.New("installation_registration_invalid")
	}
	for _, path := range []string{record.BinDir, record.AppsDir, record.UnitDir, record.Descriptor} {
		if !validPath(path) || path == options.Root || strings.HasPrefix(path, options.Root+"/") {
			return registration{}, errors.New("installation_registration_invalid")
		}
	}
	return record, nil
}

// Состав внешних файлов вычисляется из режима, как при установке.
// Изменение переменных XDG после установки не переносит файлы регистрации.
func (record registration) options(options Options, mode string) Options {
	options.Mode = mode
	options.BinDir = record.BinDir
	options.AppsDir = record.AppsDir
	options.UnitDir = record.UnitDir
	options.Descriptor = ""
	if mode == "local" {
		options.Descriptor = record.Descriptor
	}
	return options
}
