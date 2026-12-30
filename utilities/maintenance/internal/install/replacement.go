package install

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"

	"grigdesk.local/tools/utilities/internal/installation"
)

type relocation struct {
	original string
	reserved string
	info     os.FileInfo
}

type changes struct {
	held  []relocation
	added []publication
}

// До последнего переключения сохраняем каждое прежнее имя рядом с оригиналом.
// Ссылки на службу перемещаются как ссылки, их цель не раскрывается.
func (changes *changes) hold(path string, expected os.FileInfo) error {
	if err := installation.CheckParents(filepath.Dir(path)); err != nil {
		return err
	}
	target := filepath.Join(filepath.Dir(path), ".grigdesk-retired-"+installation.UUID())
	var err error
	if expected.IsDir() {
		err = installation.MoveOwnedDirectory(path, target, installation.FileIdentity(expected))
	} else {
		err = installation.MoveNoReplace(path, target)
	}
	info, inspect := os.Lstat(target)
	if inspect != nil || !os.SameFile(expected, info) {
		return errors.Join(err, errors.New("installation_target_changed"))
	}
	changes.held = append(changes.held, relocation{original: path, reserved: target, info: info})
	return err
}

// При ошибке возвращаем сохранённые имена без затирания появившихся файлов.
// После успешного переключения удаляем лишь прежние объекты по их inode.
func (changes *changes) finish(commit bool) error {
	var failures []error
	if !commit {
		for _, added := range changes.added {
			if err := checkPublications([]publication{added}); err == nil {
				failures = append(failures, os.Remove(added.Path))
			} else {
				failures = append(failures, err)
			}
		}
	}
	for _, held := range slices.Backward(changes.held) {
		info, err := os.Lstat(held.reserved)
		if err != nil || !os.SameFile(info, held.info) {
			failures = append(failures, errors.New("installation_target_changed"))
			continue
		}
		if commit {
			failures = append(failures, os.RemoveAll(held.reserved))
		} else {
			failures = append(failures, installation.MoveNoReplace(held.reserved, held.original))
		}
	}
	return errors.Join(failures...)
}

// Удаляем лишь штатную ссылку автозапуска именно на нашу службу.
// Не запускаем systemctl disable, который мог бы затронуть чужой unit с тем же именем.
func (changes *changes) unlinkService(path string) error {
	parent := filepath.Join(filepath.Dir(path), "default.target.wants")
	if err := installation.CheckParents(parent); err != nil {
		return err
	}
	link := filepath.Join(parent, filepath.Base(path))
	info, err := os.Lstat(link)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || info.Mode()&os.ModeSymlink == 0 {
		return errors.New("installation_publish_conflict")
	}
	target, err := os.Readlink(link)
	if err != nil {
		return err
	}
	if !filepath.IsAbs(target) {
		target = filepath.Join(parent, target)
	}
	if filepath.Clean(target) != path {
		return errors.New("installation_publish_conflict")
	}
	return changes.hold(link, info)
}

// Общие исправные файлы оставляем на месте. Недостающие создаём обычной
// публикацией, а ненужные после смены роли предварительно сверяем с шаблоном.
func (changes *changes) reconcile(before, after []publication) error {
	for _, target := range before {
		if slices.ContainsFunc(after, func(next publication) bool { return next.Path == target.Path }) {
			continue
		}
		if filepath.Base(target.Path) == "grigdesk-server.service" {
			if err := changes.unlinkService(target.Path); err != nil {
				return err
			}
		}
		info, err := os.Lstat(target.Path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() {
			return errors.New("installation_publish_conflict")
		}
		if err := checkPublications([]publication{target}); err != nil {
			return err
		}
		if err := changes.hold(target.Path, info); err != nil {
			return err
		}
	}
	for _, target := range after {
		if _, err := os.Lstat(target.Path); errors.Is(err, os.ErrNotExist) {
			if err := os.MkdirAll(filepath.Dir(target.Path), 0o700); err != nil {
				return err
			}
			if err := installation.PublishFile(target.Path, target.Bytes, os.FileMode(target.Mode)); err != nil {
				return err
			}
			changes.added = append(changes.added, target)
		}
	}
	return checkPublications(after)
}

// Новая программа собирается рядом, со старым идентификатором и порогом версии.
// При ошибке проверки архива остаются прежние файлы и все внешние регистрации.
func replacement(ctx context.Context, stage string, options Options, receipt installation.Receipt,
	record registration, previous installation.Pointer, release selectedRelease) ([]publication, error) {
	before := receipt.Mode
	receipt.Mode = options.Mode
	next := newPointer(receipt, release.Manifest.Version)
	next.Floor = previous.Floor
	if err := stageFiles(ctx, stage, options.Source, release, receipt, next); err != nil {
		return nil, err
	}
	if err := ensureProfiles(options); err != nil {
		return nil, err
	}
	if before == "remote" && receipt.Mode != "remote" && record.Data.Ino == 0 {
		record.Data = profileIdentity(receipt.DataHome, true)
	}
	if before == "server" && receipt.Mode != "server" && record.Profile.Ino == 0 {
		record.Profile = profileIdentity(receipt.UserData, false)
	}
	if err := publishPrivateRecord(filepath.Join(stage, registrationPath), record); err != nil {
		return nil, err
	}
	if err := publishJSON(filepath.Join(stage, "current.json"), next); err != nil {
		return nil, err
	}
	return publications(record.options(options, receipt.Mode), receipt, next), nil
}

// Сначала готовим и проверяем все файлы. Смену корня выполняем последней,
// после неё в списке на очистку остаются только проверенные старые объекты.
func replaceInstallation(ctx context.Context, layout *installation.Layout, record registration,
	options Options, pointer installation.Pointer, release selectedRelease, old []publication) (result error) {
	root := options.Root
	original, err := os.Lstat(root)
	if err != nil {
		return err
	}
	if err := checkPublications(old); err != nil {
		return err
	}
	var targets []string
	if options.Action == "purge" {
		targets, err = purgeTargets(layout.Receipt, record)
		if err != nil {
			return err
		}
	}
	var stage string
	var prepared os.FileInfo
	var desired []publication
	if !options.removing() {
		if err := requireIdle(ctx, layout, ""); err != nil {
			return err
		}
		stage, err = os.MkdirTemp(filepath.Dir(root), stageName(root))
		if err != nil {
			return err
		}
		prepared, err = os.Lstat(stage)
		if err != nil {
			return err
		}
		defer func() {
			if stage != "" {
				info, err := os.Lstat(stage)
				if err == nil && os.SameFile(info, prepared) {
					result = errors.Join(result, os.RemoveAll(stage))
				}
			}
		}()
		desired, err = replacement(ctx, stage, options, layout.Receipt, record, pointer, release)
		if err != nil {
			return err
		}
		if err := checkPublications(desired); err != nil {
			return err
		}
	}
	if err := confirmSelection(options, pointer, record); err != nil {
		return err
	}
	if err := checkMounts(append(slices.Clone(targets), root)); err != nil {
		return err
	}
	if err := checkProgram(layout); err != nil {
		return err
	}
	if err := requireIdle(ctx, layout, options.ReadySHA); err != nil {
		return err
	}

	var changes changes
	commit := false
	defer func() {
		result = errors.Join(result, changes.finish(commit))
	}()
	if err := changes.reconcile(old, desired); err != nil {
		return err
	}
	for _, target := range targets {
		info, err := os.Lstat(target)
		id := record.Data
		if target == layout.Receipt.UserData {
			id = record.Profile
		}
		if err != nil || installation.FileIdentity(info) != id {
			return errors.New("installation_profile_not_owned")
		}
		if err := changes.hold(target, info); err != nil {
			return err
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if options.removing() {
		if err := changes.hold(root, original); err != nil {
			return err
		}
	} else {
		if err := exchangeProgram(root, stage, original, prepared); err != nil {
			return err
		}
		changes.held = append(changes.held, relocation{original: root, reserved: stage, info: original})
		stage = ""
	}
	commit = true
	return installation.SyncDirectory(filepath.Dir(root))
}
