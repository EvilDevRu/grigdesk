package install

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"

	"grigdesk.local/tools/utilities/internal/installation"
)

type CheckReady func(*installation.Layout, []byte, installation.Pointer) bool

var digestText = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (options Options) removing() bool {
	return options.Action == "uninstall" || options.Action == "purge"
}

// Отдельное подтверждение распространяется только на очистку данных.
// Хеш относится к квитанции, пути из которой видел человек перед согласием.
func (options Options) validateAction() error {
	if options.ReadySHA != "" && (options.Action != "uninstall" || !digestText.MatchString(options.ReadySHA)) {
		return errors.New("installation_arguments_invalid")
	}
	if options.Action == "" {
		if options.ReceiptSHA != "" || options.Confirm != "" {
			return errors.New("installation_arguments_invalid")
		}
		return nil
	}

	if runtime.GOOS != "linux" || options.Migrate ||
		!slices.Contains([]string{"update", "repair", "change", "uninstall", "purge"}, options.Action) ||
		!digestText.MatchString(options.ReceiptSHA) {
		return errors.New("installation_arguments_invalid")
	}
	if options.Action == "purge" && options.Confirm != "DELETE" ||
		options.Action != "purge" && options.Confirm != "" {
		return errors.New("installation_purge_consent_required")
	}
	return nil
}

// OpenSelected сверяет исходную квитанцию при каждом открытии установки.
// Старый автоматический вызов без диалога передаёт только режим и пути.
func OpenSelected(options Options) (*installation.Layout, error) {
	layout, err := installation.Open(options.Root)
	if err != nil {
		return nil, err
	}
	receipt := layout.Receipt
	raw, err := layout.ReadPrivate("installation.json")
	if err != nil || options.Action != "" && installation.Hash(raw) != options.ReceiptSHA ||
		options.DataHome != receipt.DataHome || options.UserData != receipt.UserData ||
		(options.Action == "change") == (options.Mode == receipt.Mode) {
		_ = layout.Close()
		return nil, errors.New("installation_selection_changed")
	}
	return layout, nil
}

// Установщик владеет внешней блокировкой. Внутреннюю блокировку берём лишь
// для работ с остановленной программой. Обычным обновлением управляет его служба.
func maintain(ctx context.Context, options Options, release selectedRelease, ready CheckReady) error {
	layout, err := OpenSelected(options)
	if err != nil {
		return err
	}
	defer layout.Close()

	record, err := registeredPaths(layout, options)
	if err != nil {
		return err
	}
	previous := record.options(options, layout.Receipt.Mode)
	if options.Action == "update" {
		return handleExisting(ctx, previous, release)
	}

	update := filepath.Join(options.Root, "update")
	if err := installation.CheckParents(update); err != nil {
		return err
	}
	unlock, err := installation.AcquireLock(filepath.Join(update, "installation.install-lock"))
	if err != nil {
		return err
	}
	defer unlock()

	pointer, err := layout.RecordedCurrent()
	if err != nil || pointer.Format != 2 {
		return errors.New("installation_pointer_invalid")
	}
	if options.ReadySHA != "" {
		job, err := layout.ReadPrivate("update/job.json")
		if err != nil || installation.Hash(job) != options.ReadySHA ||
			ready == nil || !ready(layout, job, pointer) {
			return errors.New("installation_busy")
		}
	}
	if err := verifyMaintenanceRelease(layout, pointer, options, release); err != nil {
		return err
	}
	if err := installation.CheckParents(filepath.Join(options.Root, "generations")); err != nil {
		return err
	}
	old := publications(previous, layout.Receipt, pointer)
	return replaceInstallation(ctx, layout, record, options, pointer, release, old)
}

// Загрузка может занять несколько минут. Перед переключением снова открываем
// выбранную папку, чтобы не применить согласие к другой установке или версии.
func confirmSelection(options Options, pointer installation.Pointer, record registration) error {
	current, err := OpenSelected(options)
	if err != nil {
		return err
	}
	defer current.Close()
	selected, err := current.RecordedCurrent()
	if err != nil || !samePointer(pointer, selected) {
		return errors.New("installation_selection_changed")
	}
	registered, err := registeredPaths(current, options)
	if err != nil || registered != record {
		return errors.New("installation_registration_changed")
	}
	return nil
}

// Восстановление и смена состава работают с тем же подписанным выпуском.
// Переход на другую версию остаётся за проверками канала и протоколом обновления.
func verifyMaintenanceRelease(layout *installation.Layout, active installation.Pointer,
	options Options, release selectedRelease) error {
	current, err := layout.Manifest(*active.Control, "control")
	if err != nil {
		return err
	}
	if !options.removing() {
		if current.Digest != release.Manifest.Digest {
			return errors.New("installation_matching_release_required")
		}
		if options.Source != "" {
			if err := layout.VerifyInstaller(options.Source, current.Digest); err != nil {
				return err
			}
		}
	}
	cutover, err := readCutover(layout)
	if !errors.Is(err, os.ErrNotExist) && (err != nil || cutover.Stage != "generation_active") {
		return errors.New("installation_busy")
	}
	return nil
}

// Не посылаем сигналов работающим окнам, серверу и работникам обновления.
// Старые отметки завершившихся процессов проверяем тем же способом, что при миграции.
func requireIdle(ctx context.Context, layout *installation.Layout, readySHA string) error {
	state := cutoverIntent{InstallationID: layout.Receipt.InstallationID}
	journals := []string{"prepare-process.json", "worker-process.json", "server-process.json"}
	if readySHA == "" {
		journals = append(journals, "job.json")
	} else {
		// Ранее проверили подписанное задание. Повторно привязываем согласие
		// к тем же байтам перед удалением, включая отсутствие подтверждения.
		job, err := layout.ReadPrivate("update/job.json")
		if err != nil || installation.Hash(job) != readySHA {
			return errors.New("installation_busy")
		}
	}
	for _, name := range journals {
		if err := proveCutoverJournal(layout, name, state); err != nil {
			return errors.New("installation_busy")
		}
	}
	entries, err := os.ReadDir(filepath.Join(layout.Receipt.Root, "generations"))
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.IsDir() || !installation.ValidVersion(entry.Name()) {
			return errors.New("installation_unmanaged_file")
		}
		state.Legacy = append(state.Legacy, oldGeneration{Version: entry.Name()})
	}
	if err := censusLegacy(ctx, layout.Receipt.Root, state); err != nil {
		return errors.Join(errors.New("installation_busy"), err)
	}
	return ctx.Err()
}
