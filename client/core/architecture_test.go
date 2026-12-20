package main

import (
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

const root = "grigdesk.local/tools/client/core/"

// Выделяем корень раздела, сохраняя свободу организации его внутренних пакетов.
// Регистрация зависимостей между разделами разрешена только в точке сборки.
func owner(name string) string {
	if !strings.HasPrefix(name, "modules/") {
		return ""
	}
	id, _, _ := strings.Cut(strings.TrimPrefix(name, "modules/"), "/")
	return id
}

// Чистые правила и сценарий отправки не зависят от файловой системы или сети.
// Платформа не знает о разделах, общий каталог не зависит от устройства чата.
func allowed(from, dep string) bool {
	pure := strings.HasPrefix(from, "internal/") && from != "internal/testserver" ||
		from == "modules/chats/submit"
	target, local := strings.CutPrefix(dep, root)
	if !local {
		sideEffect := dep == "C" || dep == "os" || strings.HasPrefix(dep, "os/") ||
			dep == "net" || strings.HasPrefix(dep, "net/") || dep == "syscall"
		return !pure || !sideEffect
	}
	if from == "." {
		return target == "application"
	}
	if target == "application" || target == "internal/testserver" {
		return false
	}
	if from == "application" {
		return true
	}
	if strings.HasPrefix(from, "platform/") {
		return strings.HasPrefix(target, "platform/")
	}
	if owner(target) != "" {
		return owner(target) == owner(from) && !pure
	}
	if target == "internal/chat" && owner(from) != "chats" {
		return false
	}
	return !pure || strings.HasPrefix(target, "internal/")
}

// Читаем импорты независимо от платформы сборки. Даже зависимости Android
// проверяются при обычном запуске тестов на Linux без установки Android SDK.
func TestCoreDependencies(t *testing.T) {
	err := fs.WalkDir(os.DirFS("."), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			return err
		}
		file, err := parser.ParseFile(token.NewFileSet(), name, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, spec := range file.Imports {
			dep, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			if !allowed(path.Dir(name), dep) {
				t.Errorf("Запрещённая зависимость %s → %s", name, dep)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// Оболочка и библиотека компонентов не импортируют страницы. Локальные импорты
// между разделами запрещены, вход в другой раздел проходит через события.
func TestViewDependencies(t *testing.T) {
	ui := os.DirFS("../ui")
	imports := regexp.MustCompile(`(?m)^\s*import\s+["']([^"']+)["']`)
	err := fs.WalkDir(ui, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(name, ".qml") || name == "Main.qml" {
			return err
		}
		data, err := fs.ReadFile(ui, name)
		if err != nil {
			return err
		}
		for _, match := range imports.FindAllSubmatch(data, -1) {
			dep := path.Join(path.Dir(name), string(match[1]))
			if !fs.ValidPath(dep) || dep == "modules" || (owner(dep) != "" && owner(dep) != owner(name)) {
				t.Errorf("Запрещённый импорт %s → %s", name, dep)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
