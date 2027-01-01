package host

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

// Чтение через удержанный корень ограничено длиной и не разыменовывает
// вложенные переходы. Для файла статуса входа не требуем DACL движка.
func TestWindowsReadContained(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "аккаунт с пробелами")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "status"), []byte("value"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		path, size, want string
	}{
		{"аккаунт с пробелами/status", "4", "valu"},
		{"аккаунт с пробелами/status", "6", "value"},
		{"../status", "1", ""},
		{"аккаунт с пробелами/status:stream", "7", ""},
		{"аккаунт с пробелами/status", "99999999", ""},
		{"аккаунт с пробелами", "1", ""},
	} {
		var out bytes.Buffer
		ok, rc := TrustedReadCommand([]string{"_windows-read-contained", root, test.path, test.size}, &out)
		if !ok || (rc == 0) != (test.want != "") || out.String() != test.want {
			t.Errorf("%s: handled=%t rc=%d bytes=%q", test.path, ok, rc, out.String())
		}
	}
}

// Изображения могут содержать нулевые байты. При нехватке лимита,
// подмене файла ссылкой или запросе потока клиент не получает даже часть файла.
func TestWindowsReadContainedFile(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "папка")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(dir, "имя 1.png")
	raw := []byte{0x89, 'P', 'N', 'G', 0, 0xff}
	if err := os.WriteFile(name, raw, 0600); err != nil {
		t.Fatal(err)
	}

	for _, step := range []struct {
		file, limit string
		code        int
	}{
		{"папка/имя 1.png", "6", 0},
		{"папка/имя 1.png", "10000000", 0},
		{"папка/имя 1.png", "5", 4},
		{"папка/имя 1.png", "10000001", 2},
		{"папка/имя 1.png:stream", "16", 3},
		{"../имя 1.png", "16", 3},
		{"папка", "16", 3},
	} {
		var out bytes.Buffer
		args := []string{"_windows-read-contained", root, step.file, step.limit, "file"}
		ok, rc := TrustedReadCommand(args, &out)
		if !ok || rc != step.code || (rc == 0 && !bytes.Equal(out.Bytes(), raw)) || (rc != 0 && out.Len() != 0) {
			t.Errorf("%+v: handled=%t rc=%d bytes=%x", step, ok, rc, out.Bytes())
		}
	}

	if err := os.Link(name, filepath.Join(root, "alias.png")); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	args := []string{"_windows-read-contained", root, "alias.png", "10", "file"}
	if _, rc := TrustedReadCommand(args, &out); rc != 3 || out.Len() != 0 {
		t.Errorf("Жёсткая ссылка: rc=%d bytes=%x", rc, out.Bytes())
	}
}

// Вспомогательный процесс получает argv напрямую. Сценарий CMD и путь,
// выбранный по PATH, не могут использоваться вместо физического Node.
func TestWindowsCliJob(t *testing.T) {
	for _, path := range []string{"node.exe", filepath.Join(t.TempDir(), "wrapper.cmd")} {
		ok, rc := PermitChild([]string{"_windows-cli-job", path, "--version"})
		if !ok || rc == 0 {
			t.Errorf("недопустимая команда %s: handled=%t rc=%d", path, ok, rc)
		}
	}
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ok, rc := PermitChild([]string{"_windows-cli-job", program, "-test.run=^TestWindowsProcessFixture$"})
	if !ok || rc != 0 {
		t.Fatalf("запуск доверенного процесса: handled=%t rc=%d", ok, rc)
	}
}
