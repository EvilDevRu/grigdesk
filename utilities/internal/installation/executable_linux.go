package installation

import (
	"context"
	"os"
	"os/exec"
)

// CommandContext запускает тот же проверенный файл в дочернем процессе.
// В нём ExtraFiles начинаются с номера 3. Повторно открывать путь после
// проверки нельзя, так как при смене поколения там может быть другой файл.
func (executable *Executable) CommandContext(ctx context.Context, args ...string) *exec.Cmd {
	command := exec.CommandContext(ctx, descriptorPath(3), args...)
	command.Args[0] = executable.path
	command.ExtraFiles = []*os.File{executable.file}
	return command
}

func (executable *Executable) execPath() (string, error) {
	return descriptorPath(executable.file.Fd()), nil
}
