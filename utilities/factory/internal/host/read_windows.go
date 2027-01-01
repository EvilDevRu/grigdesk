package host

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/windows"
	"grigdesk.local/tools/utilities/internal/processidentity"
)

// ProcessStartCommand возвращает время создания Win32 процесса из открытого handle.
// Недоступный процесс отличается от доказанно завершённого.
func ProcessStartCommand(args []string, out io.Writer) (bool, int) {
	if len(args) == 0 || args[0] != "_windows-starttime" {
		return false, 0
	}
	if len(args) != 2 {
		return true, 2
	}
	pid, err := strconv.Atoi(args[1])
	if err != nil || pid <= 0 || uint64(pid) > 1<<32-1 {
		return true, 2
	}
	start, dead := processidentity.Start(pid)
	if dead {
		return true, 3
	}
	if start == "" {
		return true, 4
	}
	if _, err := fmt.Fprintln(out, start); err != nil {
		return true, 4
	}
	return true, 0
}

// TrustedReadCommand читает control с проверкой того же DACL, что у движка.
// Node получает проверенные байты, а режим Unix не используется как подмена ACL.
func TrustedReadCommand(args []string, out io.Writer) (bool, int) {
	if len(args) != 0 && args[0] == "_windows-read-contained" {
		return true, readContained(args, out)
	}
	if len(args) == 0 || args[0] != "_windows-read-protected" {
		return false, 0
	}
	if len(args) != 3 || !filepath.IsAbs(args[2]) || filepath.Clean(args[2]) != args[2] {
		return true, 2
	}
	kind, name := args[1], args[2]
	path, err := filepath.EvalSymlinks(name)
	if err != nil || path != name {
		return true, 78
	}
	options := FileOptions(0)
	switch kind {
	case "directory":
		options = Directory
	case "file", "immutable", "owner":
	default:
		return true, 2
	}
	file, err := OpenPath(name, os.O_RDONLY, 0, options)
	if err != nil {
		return true, 78
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return true, 78
	}
	if options == Directory {
		if info.IsDir() && PrivateMode(file, info, 0700) {
			return true, 0
		}
		return true, 78
	}
	const limit = 16 * 1024 * 1024
	if !info.Mode().IsRegular() || !SingleLink(file, info) || info.Size() > limit ||
		!trustedReadMode(file, info, kind) {
		return true, 78
	}
	raw, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || int64(len(raw)) != info.Size() {
		return true, 78
	}
	current, err := os.Lstat(name)
	if err != nil || !os.SameFile(info, current) || current.ModTime() != info.ModTime() ||
		!SingleLink(file, current) || !trustedReadMode(file, current, kind) {
		return true, 78
	}
	if _, err := out.Write(raw); err != nil {
		return true, 74
	}

	return true, 0
}

// Без явного режима file читается только ограниченный префикс текста.
// В обоих режимах OpenAt запрещает переходы через reparse points и потоки NTFS.
func readContained(args []string, out io.Writer) int {
	whole := len(args) == 5 && args[4] == "file"
	if (!whole && len(args) != 4) || !filepath.IsAbs(args[1]) || filepath.Clean(args[1]) != args[1] ||
		strings.Contains(args[2], "\\") {
		return 2
	}
	maxBytes := (1024*1024 + 1) * 4
	if whole {
		maxBytes = 10_000_000
	}
	limit, err := strconv.Atoi(args[3])
	if err != nil || limit <= 0 || limit > maxBytes {
		return 2
	}
	root, err := os.OpenRoot(args[1])
	if err != nil {
		return 3
	}
	defer root.Close()
	file, err := OpenAt(root, args[2], os.O_RDONLY, 0, Nonblocking)
	if err != nil {
		return 3
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return 3
	}
	if whole {
		return readWholeFile(file, info, filepath.Join(args[1], args[2]), int64(limit), out)
	}
	if _, err := io.Copy(out, io.LimitReader(file, int64(limit))); err != nil {
		return 74
	}
	return 0
}

// Сопоставляем имя именно открытого файла с каноническим путём от сервера.
// Это обнаруживает в том числе замену самого корня на ссылку до os.OpenRoot.
func sameHandlePath(file *os.File, expected string) bool {
	name, err := handlePath(file)
	if err != nil {
		return false
	}
	actual := windows.UTF16ToString(name)
	if tail, ok := strings.CutPrefix(actual, `\\?\UNC\`); ok {
		actual = `\\` + tail
	} else {
		actual = strings.TrimPrefix(actual, `\\?\`)
	}
	return actual == expected
}

// Читаем с того же handle и отдаём байты только после повторной сверки.
// Код 4 отличает превышение лимита от исчезновения или замены файла.
func readWholeFile(file *os.File, info os.FileInfo, expected string, limit int64, out io.Writer) int {
	if !SingleLink(file, info) || !sameHandlePath(file, expected) {
		return 3
	}
	if info.Size() > limit {
		return 4
	}

	data := make([]byte, info.Size()+1)
	n, err := io.ReadFull(file, data)
	if err == nil {
		return 4
	}
	if int64(n) != info.Size() || (err != io.ErrUnexpectedEOF && err != io.EOF) ||
		!SingleLink(file, info) || !sameHandlePath(file, expected) {
		return 3
	}
	if _, err := out.Write(data[:n]); err != nil {
		return 74
	}
	return 0
}

func trustedReadMode(file *os.File, info os.FileInfo, kind string) bool {
	return (kind != "owner" && PrivateMode(file, info, 0400)) ||
		(kind != "immutable" && PrivateMode(file, info, 0600))
}
