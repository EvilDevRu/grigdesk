package host

import (
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

// checkExternalCLI проверяет нативный exe и аргументы скриптов, запущенных мимо leases.
// Ответ содержит только итог, командная строка и переменные чужих процессов не публикуются.
func checkExternalCLI(paths []string) int {
	if len(paths) == 0 {
		return 2
	}
	for i, path := range paths {
		if !filepath.IsAbs(path) {
			return 2
		}
		paths[i] = strings.ToLower(filepath.Clean(path))
	}

	token, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return 4
	}
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return 4
	}
	defer windows.CloseHandle(snapshot)

	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err := windows.Process32First(snapshot, &entry); ; err = windows.Process32Next(snapshot, &entry) {
		if errors.Is(err, windows.ERROR_NO_MORE_FILES) {
			return 0
		}
		if err != nil {
			return 4
		}
		if entry.ProcessID == 0 || entry.ProcessID == uint32(os.Getpid()) {
			continue
		}
		code := inspectCLIProcess(entry.ProcessID, token.User.Sid, paths)
		if code != 0 {
			return code
		}
	}
}

// inspectCLIProcess удерживает дескриптор выбранного PID до чтения аргументов.
// Защищённые системные процессы без доступного handle исключаются.
func inspectCLIProcess(pid uint32, user *windows.SID, paths []string) int {
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, pid)
	if errors.Is(err, windows.ERROR_ACCESS_DENIED) || errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
		return 0
	}
	if err != nil {
		return 4
	}
	defer windows.CloseHandle(proc)

	var token windows.Token
	if err := windows.OpenProcessToken(proc, windows.TOKEN_QUERY, &token); err != nil {
		if processExited(proc) {
			return 0
		}
		return 4
	}
	defer token.Close()

	owner, err := token.GetTokenUser()
	if err != nil {
		if processExited(proc) {
			return 0
		}
		return 4
	}
	if !owner.User.Sid.Equals(user) {
		return 0
	}

	// Физический EXE проверяется до чтения командной строки.
	executable := make([]uint16, 32768)
	size := uint32(len(executable))
	if err := windows.QueryFullProcessImageName(proc, 0, &executable[0], &size); err != nil {
		if processExited(proc) {
			return 0
		}
		return 4
	}
	image := windows.UTF16ToString(executable[:size])
	if isCLIPath(image, paths) {
		return 3
	}
	// Скриптовый bin держит известный Windows launcher. Остальные программы
	// пользователя не могут удерживать этот bin как исполняемый файл или JS.
	switch strings.ToLower(filepath.Base(image)) {
	case "node.exe", "node64.exe", "bun.exe", "deno.exe", "cmd.exe", "pwsh.exe", "powershell.exe":
	default:
		return 0
	}
	args, err := windowsProcessArgs(proc)
	if errors.Is(err, windows.STATUS_INVALID_INFO_CLASS) || errors.Is(err, windows.STATUS_NOT_IMPLEMENTED) {
		args, err = windowsProcessArgsFromParameters(pid)
	}
	if err != nil {
		if processExited(proc) {
			return 0
		}
		return 4
	}
	for _, arg := range args {
		if isCLIPath(arg, paths) {
			return 3
		}
	}
	return 0
}

// isCLIPath сопоставляет только абсолютные пути с границами каталогов.
func isCLIPath(arg string, paths []string) bool {
	if !filepath.IsAbs(arg) {
		return false
	}
	file := strings.ToLower(filepath.Clean(arg))
	if file == paths[0] || strings.HasPrefix(file, paths[0]+string(filepath.Separator)) {
		return true
	}
	for _, alias := range paths[1:] {
		if file == alias {
			return true
		}
	}
	return false
}

func processExited(proc windows.Handle) bool {
	state, err := windows.WaitForSingleObject(proc, 0)
	return err == nil && state == windows.WAIT_OBJECT_0
}

// windowsProcessArgs читает ProcessCommandLineInformation ограниченным буфером.
// Указатель UNICODE_STRING проверяется на принадлежность буферу до разыменования.
func windowsProcessArgs(proc windows.Handle) ([]string, error) {
	// Предел длины CreateProcessW — 32767 UTF-16 единиц.
	buffer := make([]byte, 128*1024)
	start := uintptr(unsafe.Pointer(&buffer[0]))
	err := windows.NtQueryInformationProcess(proc, windows.ProcessCommandLineInformation,
		unsafe.Pointer(&buffer[0]), uint32(len(buffer)), nil)
	if err != nil {
		return nil, err
	}

	value := (*windows.NTUnicodeString)(unsafe.Pointer(&buffer[0]))
	address := uintptr(unsafe.Pointer(value.Buffer))
	if value.Length == 0 {
		return nil, nil
	}
	if value.Length%2 != 0 || address < start || address+uintptr(value.Length) > start+uintptr(len(buffer)) {
		return nil, windows.ERROR_INVALID_DATA
	}

	line := windows.UTF16ToString(unsafe.Slice(value.Buffer, int(value.Length)/2))
	return windows.DecomposeCommandLine(line)
}

// windowsProcessArgsFromParameters поддерживает системы, где класс 60 недоступен.
// Дескриптор даёт право читать только память того же выбранного PID. Читаются
// поля документированных PEB и RTL_USER_PROCESS_PARAMETERS без Environment.
func windowsProcessArgsFromParameters(pid uint32) ([]string, error) {
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_INFORMATION|windows.PROCESS_VM_READ, false, pid)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(proc)

	var wow64 uintptr
	if err := windows.NtQueryInformationProcess(proc, windows.ProcessWow64Information,
		unsafe.Pointer(&wow64), uint32(unsafe.Sizeof(wow64)), nil); err != nil {
		return nil, err
	}
	pointerSize := int(unsafe.Sizeof(wow64))
	paramOffset := unsafe.Offsetof(windows.PEB{}.ProcessParameters)
	commandOffset := unsafe.Offsetof(windows.RTL_USER_PROCESS_PARAMETERS{}.CommandLine)
	peb := wow64
	if wow64 != 0 {
		pointerSize, paramOffset, commandOffset = 4, 0x10, 0x40
	} else {
		var basic windows.PROCESS_BASIC_INFORMATION
		if err := windows.NtQueryInformationProcess(proc, windows.ProcessBasicInformation,
			unsafe.Pointer(&basic), uint32(unsafe.Sizeof(basic)), nil); err != nil {
			return nil, err
		}
		peb = uintptr(unsafe.Pointer(basic.PebBaseAddress))
	}

	pointer := make([]byte, pointerSize)
	if err := readProcessBytes(proc, peb+paramOffset, pointer); err != nil {
		return nil, err
	}
	params := processPointer(pointer)
	command := make([]byte, 2*pointerSize)
	if err := readProcessBytes(proc, params+commandOffset, command); err != nil {
		return nil, err
	}
	size := int(binary.LittleEndian.Uint16(command))
	if size == 0 {
		return nil, nil
	}
	if size%2 != 0 {
		return nil, windows.ERROR_INVALID_DATA
	}

	text := make([]byte, size)
	if err := readProcessBytes(proc, processPointer(command[pointerSize:]), text); err != nil {
		return nil, err
	}
	units := make([]uint16, size/2)
	for i := range units {
		units[i] = binary.LittleEndian.Uint16(text[2*i:])
	}
	return windows.DecomposeCommandLine(windows.UTF16ToString(units))
}

func processPointer(data []byte) uintptr {
	if len(data) == 4 {
		return uintptr(binary.LittleEndian.Uint32(data))
	}
	return uintptr(binary.LittleEndian.Uint64(data))
}

// readProcessBytes требует полный ответ ОС. Частичные чтения не доказывают,
// что процесс не пользуется выбранным CLI.
func readProcessBytes(proc windows.Handle, address uintptr, data []byte) error {
	var size uintptr
	if err := windows.ReadProcessMemory(proc, address, &data[0], uintptr(len(data)), &size); err != nil {
		return err
	}
	if size != uintptr(len(data)) {
		return windows.ERROR_INVALID_DATA
	}
	return nil
}
