package state

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"unicode/utf8"

	"grigdesk.local/tools/utilities/factory/internal/route"
)

// RunOutput привязан к уже выданной эпохе. Агент получает только каталог файла.
// Ключ из профиля разрешается в имя документа до запуска внешнего процесса.
type RunOutput struct {
	store          Store
	id             RunIdentity
	key, name, dir string
}

// NewRunOutput создаёт пустой каталог рядом с очередью сдачи конкретного запуска.
// Существующее имя, включая ссылку или каталог прошлого запуска, использовать нельзя.
func (s Store) NewRunOutput(id RunIdentity, key string) (*RunOutput, error) {
	name := route.StageOutputName(id.Task, key)
	if !id.Valid() || name == "" || name != filepath.Base(name) {
		return nil, fmt.Errorf("неверный выходной документ этапа")
	}
	run, _, err := s.ReadRun(id)
	if err != nil || run.State != "active" || run.Identity != id {
		return nil, fmt.Errorf("выходной документ требует активного запуска: %w", ErrConflict)
	}
	parent := filepath.Dir(s.StatusRequestDir(id))
	root, err := openControl(parent, false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if err := root.Mkdir("output", 0700); err != nil {
		return nil, err
	}
	return &RunOutput{store: s, id: id, key: key, name: name, dir: filepath.Join(parent, "output")}, nil
}

func (o *RunOutput) Path() string {
	return filepath.Join(o.dir, o.name)
}

// Match исключает передачу выхода предыдущей эпохи при смене исполнителя.
// Имена каталогов и документа хост никогда не принимает из очереди.
func (o *RunOutput) Match(store Store, id RunIdentity) bool {
	return o.store == store && o.id == id && o.name != "" && o.dir != ""
}

// FrozenOutput передаёт проверке те же байты, которые попадут в витрину.
// Проверка не открывает для чтения изменяемые имена из песочницы повторно.
type FrozenOutput struct {
	output *RunOutput
	Target route.StageOutput
	data   []byte
}

// Freeze допускает только done от текущей эпохи и обычный текстовый документ.
// Предпроверка в оболочке агента не заменяет доверенный хук на этой закрытой копии.
func (o *RunOutput) Freeze() (*FrozenOutput, error) {
	run, _, err := o.store.ReadRun(o.id)
	if err != nil || run.Identity != o.id || run.State != "committed" || run.Result != "done" {
		return nil, fmt.Errorf("запуск не подтвердил сдачу документа: %w", ErrConflict)
	}
	root, err := openControl(o.dir, false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	data, err := readTrusted(root, o.name, metadataBytes, legacyProjection)
	if err != nil {
		return nil, fmt.Errorf("документ %s: %w", o.key, err)
	}
	if len(bytes.TrimSpace(data)) == 0 || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return nil, fmt.Errorf("документ %s пуст или не является текстом UTF-8", o.key)
	}
	file, err := os.CreateTemp(o.store.ControlDir, ".stage-output-")
	if err != nil {
		return nil, err
	}
	_, writeErr := file.Write(data)
	if err := errors.Join(writeErr, file.Chmod(0400), file.Close()); err != nil {
		os.Remove(file.Name())
		return nil, err
	}
	return &FrozenOutput{
		output: o, data: data, Target: route.StageOutput{Key: o.key, Path: file.Name()},
	}, nil
}

// Publish сверяет эпоху ещё раз после хука под блокировками запуска и проекции.
// При повторе атомарно устанавливаются те же проверенные байты.
func (f *FrozenOutput) Publish() error {
	o := f.output
	handle, _, err := o.store.openRun(o.id, true)
	if err != nil {
		return err
	}
	defer handle.close()
	run, _, _, err := handle.readCurrent(o.id)
	if err != nil || run.Identity != o.id || run.State != "committed" || run.Result != "done" {
		return fmt.Errorf("сдача выходного документа устарела: %w", ErrConflict)
	}
	return publishFile(handle.project.root, o.name, f.data, ownerMode, true)
}
