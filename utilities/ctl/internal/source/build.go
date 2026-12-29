package source

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
	ctlterm "grigdesk.local/tools/utilities/ctl/internal/terminal"
)

type builder struct {
	settings      service.Settings
	term          service.Terminal
	events        *os.File
	log           *buildLog
	progress      *ctlterm.Progress
	lang          i18n.CLI
	progressMu    sync.Mutex
	activeSteps   []string
	finishedSteps int
	totalSteps    int
	target        string
}

type stageTiming struct {
	ID         string `json:"id"`
	DurationMS int64  `json:"durationMs"`
}

type buildHistory struct {
	Version  int                      `json:"version"`
	Variants map[string][]stageTiming `json:"variants"`
}

// Build оставляет полный поток команд в журнале и показывает стадию в терминале.
// В потоковом режиме сохраняются исходные команды и события fd 3.
func Build(ctx context.Context, settings service.Settings, target string, screen bool, term service.Terminal) int {
	if target == "" {
		target = "all"
	}
	runner := &builder{settings: settings, term: term, target: target, lang: i18n.CLIForEnvironment(settings.Env)}
	if !screen {
		runner.term.Choose = nil
	}
	if settings.Env["GRIGDESK_CTL_BUILD_OBSERVED"] == "1" {
		fd := os.NewFile(3, "build-events")
		if _, err := fd.Stat(); err == nil {
			runner.events = fd
		}
	}
	if screen {
		log, err := openBuildLog(settings)
		if err != nil {
			return term.Fail("Не удалось открыть журнал сборки: "+err.Error(), 1)
		}
		defer log.Close()
		runner.log = log
		runner.progress = ctlterm.NewProgress(term.Stderr, settings.Env, true)
		runner.totalSteps = buildStageCount(target)
		defer runner.progress.Close()

		if term.Screen == nil || !term.Screen.Positioned() {
			console := ctlterm.NewScreen(term.Stdout, settings.Env)
			title := runner.lang.Text("build") + " GrigDesk · " + target
			terminalWrite(term.Stdout, console.Label(title, ctlterm.Accent)+"\n")
		}
		terminalWrite(term.Stdout, logLabel(runner.lang, log.Name)+"\n")
		runner.progress.Update(runner.lang.Text("preparing"), "", 0, runner.totalSteps)
	}
	rc := runner.run(ctx)
	if ctx.Err() != nil {
		rc = 130
	}
	runner.progress.Close()
	if runner.log != nil {
		runner.log.Finish(target, rc)
		if rc == 0 {
			console := ctlterm.NewScreen(term.Stdout, settings.Env)
			terminalWrite(term.Stdout, console.Label(runner.lang.Text("buildDone"), ctlterm.Success)+"\n")
		} else {
			console := ctlterm.NewScreen(term.Stderr, settings.Env)
			failure := strings.NewReplacer("{code}", strconv.Itoa(rc), "{log}", logLabel(runner.lang, runner.log.Name)).
				Replace(runner.lang.Text("buildFailed"))
			terminalWrite(term.Stderr, console.Label(failure, ctlterm.Error)+"\n")
			terminalWrite(term.Stderr, runner.log.Tail())
		}
	}
	return rc
}

func logLabel(lang i18n.CLI, path string) string {
	return strings.ReplaceAll(lang.Text("log"), "{path}", service.Printable(path))
}

func terminalWrite(output io.Writer, value string) {
	_, _ = io.WriteString(output, value)
}

func (runner *builder) event(kind, id string, status ...int) {
	if runner.progress != nil && (kind == "start" || kind == "end") {
		runner.showStage(kind, id, status)
	}
	if runner.events == nil {
		return
	}
	line := kind + "\t" + id
	if len(status) > 0 {
		line += "\t" + strconv.Itoa(status[0])
	}
	terminalWrite(runner.events, line+"\n")
}

// buildStageCount учитывает только стадии, известные до запуска выбранной цели.
// Число стадий используется только индикатором текущей цели.
func buildStageCount(target string) int {
	all := 6
	if runtime.GOOS == "linux" {
		all += 2
	}

	return map[string]int{
		"apk":     1,
		"qt":      2,
		"factory": 1,
		"window":  2,
		"server":  5,
		"all":     all,
	}[target]
}

// showStage удерживает на экране активные параллельные стадии до их завершения.
// Ошибка не прибавляет выполненную работу, а 100% относится к общему итогу команды.
func (runner *builder) showStage(kind, id string, status []int) {
	runner.progressMu.Lock()
	defer runner.progressMu.Unlock()
	if kind == "start" {
		runner.activeSteps = append(runner.activeSteps, id)
	} else {
		if index := slices.Index(runner.activeSteps, id); index >= 0 {
			runner.activeSteps = slices.Delete(runner.activeSteps, index, index+1)
		}
		if len(status) != 0 && status[0] == 0 {
			runner.finishedSteps++
		}
	}
	if len(runner.activeSteps) == 0 {
		runner.progress.Line()
		return
	}
	names := make([]string, 0, len(runner.activeSteps))
	for _, active := range runner.activeSteps {
		key := "steps." + active
		label := runner.lang.Text(key)
		if label == key {
			label = active
		}
		names = append(names, label)
	}
	runner.progress.Update(strings.Join(names, " · "), "", runner.finishedSteps, runner.totalSteps)
}

func (runner *builder) execute(ctx context.Context, cwd, command string, argv ...string) *exec.Cmd {
	child := exec.CommandContext(ctx, command, argv...)
	child.Dir = cwd
	child.Env = os.Environ()
	child.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	child.Cancel = func() error {
		err := syscall.Kill(-child.Process.Pid, syscall.SIGTERM)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
	child.WaitDelay = 2 * time.Second
	return child
}

func (runner *builder) step(ctx context.Context, id, cwd, command string, argv ...string) int {
	return runner.runStep(ctx, id, cwd, 0, command, argv...)
}

// runStep пишет весь вывод в журнал и сохраняет исходный код для событий fd 3.
// Дополнительный допустимый код обозначает результат проверки, а не сбой команды.
func (runner *builder) runStep(ctx context.Context, id, cwd string, accepted int, command string, argv ...string) int {
	if id != "" {
		runner.event("start", id)
	}
	start := time.Now()
	child := runner.execute(ctx, cwd, command, argv...)
	child.Stdout, child.Stderr = runner.term.Stdout, runner.term.Stderr
	if runner.log != nil {
		child.Stdout, child.Stderr = runner.log, runner.log
	}
	// Сборка не принимает строки из управляющего терминала.
	err := child.Run()
	rc := service.ExitCode(err)
	if rc != 0 {
		var result *exec.ExitError
		if !errors.As(err, &result) {
			terminalWrite(child.Stderr, service.Printable(err.Error())+"\n")
		}
	}
	if id != "" {
		runner.event("end", id, rc)
	}
	if runner.log != nil && id != "" {
		runner.log.Record(id, time.Since(start))
		if rc != 0 && rc != accepted {
			runner.progress.Line()
			terminalWrite(runner.term.Stderr, fmt.Sprintf("Сбой стадии %s (код %d)\n", id, rc))
		}
	}
	return rc
}

func (runner *builder) run(ctx context.Context) int {
	root, target := runner.settings.Root, runner.target
	switch target {
	case "factory":
		return runner.factory(ctx)
	case "apk":
		return runner.step(ctx, "apk.build", root, filepath.Join(root, "tools", "mobile"), "build")
	case "qt", "window":
		return runner.qt(ctx)
	case "server", "all":
		if code := runner.dependencies(ctx); code != 0 {
			return code
		}
		if target == "all" {
			return runner.all(ctx)
		}

		return runner.server(ctx)
	default:
		return 2
	}
}

// Только сервер использует npm. Подготовка нужна до параллельных заданий,
// поскольку упаковка сервера включает его зависимости и сайт руководства.
func (runner *builder) dependencies(ctx context.Context) int {
	return runner.step(ctx, "server.dependencies", filepath.Join(runner.settings.Root, "server"),
		"npm", "install", "--no-audit", "--no-fund")
}

// parallelSteps дожидается всех независимых стадий, в том числе при отказе одной.
// Итоговый код выбирается по порядку стадий, независимо от времени их завершения.
func parallelSteps(ctx context.Context, operations ...func(context.Context) int) int {
	statuses := make([]int, len(operations))
	var group sync.WaitGroup
	for index, operation := range operations {
		group.Go(func() { statuses[index] = operation(ctx) })
	}
	group.Wait()
	for _, code := range statuses {
		if code != 0 {
			return code
		}
	}
	return 0
}

// Вне Linux собираются только серверные компоненты и утилиты.
// Привязка сервера меняется только явной командой после остановки прежнего процесса.
func (runner *builder) all(ctx context.Context) int {
	steps := []func(context.Context) int{runner.server, runner.utilities}
	summary := "Собраны сервер и утилиты Go."
	if runtime.GOOS == "linux" {
		steps = append(steps, runner.qt)
		summary = "Собраны сервер, Qt-клиент и утилиты Go."
	}

	if code := parallelSteps(ctx, steps...); code != 0 {
		return code
	}
	runner.serverHint(ctx)
	return runner.term.Say(summary)
}

func (runner *builder) utilities(ctx context.Context) int {
	root := runner.settings.Root
	output := filepath.Join(root, "bin", "utilities")
	return runner.step(ctx, "utilities.build", root, "bash", filepath.Join(root, "tools", "build-go-utilities.sh"), output)
}

// factory использует один сборщик для отдельной цели и серверной цепочки.
// Публикация кандидата не меняет runtime работающего сервера.
func (runner *builder) factory(ctx context.Context) int {
	root := runner.settings.Root
	tool := filepath.Join(root, "tools", "build-factory.sh")
	return runner.step(ctx, "factory.build", root, "bash", tool, filepath.Join(root, "bin"))
}

func (runner *builder) server(ctx context.Context) int {
	if code := runner.factory(ctx); code != 0 {
		return code
	}
	root := runner.settings.Root
	data := runner.settings.DataHome
	cacheDir := runner.settings.Env["XDG_CACHE_HOME"]
	if cacheDir == "" {
		cacheDir = filepath.Join(runner.settings.Home, ".cache")
	}
	cache := filepath.Join(cacheDir, "grigdesk", "server-binary")
	tool := filepath.Join(root, "server", "scripts", "ctlBuild.mts")
	if code := runner.step(ctx, "server.node", root, "node", tool, "prepare-runtime", filepath.Join(cache, "cache")); code != 0 {
		return code
	}
	server := filepath.Join(root, "server")
	build := []string{"--prefix", server, "run", "build:binary", "--",
		"--out-dir", filepath.Join(cache, "out"), "--cache-dir", filepath.Join(cache, "cache")}
	if runtime.GOOS == "linux" && runtime.GOARCH == "amd64" {
		build = append(build, "--factory-candidate", filepath.Join(root, "bin", "factory"))
	}
	if code := runner.step(ctx, "server.build", root, "npm", build...); code != 0 {
		return code
	}
	target := filepath.Join(root, "bin", "grigdesk-server")
	arguments := []string{"--prefix", server, "run", "install:binary", "--",
		"--binary", filepath.Join(cache, "out", "grigdesk-server"), "--target", target,
		"--releases-dir", filepath.Join(data, "runtimes", "server", "releases")}
	if code := runner.step(ctx, "server.install", root, "npm", arguments...); code != 0 {
		return code
	}
	if runner.target != "all" {
		runner.serverHint(ctx)
		terminalWrite(runner.term.Stdout, "Поставлен сервер: "+target+"\n")
	}
	return 0
}

// Подсказка появляется только после успешной сборки и при другом выборе.
// Проба читает описание через тот же разбор, что и команда выбора.
func (runner *builder) serverHint(ctx context.Context) {
	root := runner.settings.Root
	tool := filepath.Join(root, "server", "scripts", "ctlBuild.mts")
	target := filepath.Join(root, "bin", "grigdesk-server")
	if err := runner.execute(ctx, root, "node", tool, "check-desktop", target).Run(); err == nil {
		return
	}

	runner.event("hint", "select-server")
	terminalWrite(runner.term.Stdout, fmt.Sprintf("Для выбора этого сервера окном: grigdesk-ctl desktop use-server %q\n",
		filepath.Join(runner.settings.Root, "bin", "grigdesk-server")))
}

// Development оставляет npm и Node явными инструментами режима разработки.
func Development(ctx context.Context, settings service.Settings, name string, terminal service.Terminal) int {
	runner := &builder{settings: settings, term: terminal}
	root := settings.Root
	server := filepath.Join(root, "server")
	var nodeArgs []string
	if name != "deps" {
		helper := filepath.Join(server, "scripts", "dataHomeCheck.mts")
		if code := runner.step(ctx, "", root, "node", helper, "--code-root", root); code != 0 {
			return code
		}
		if _, err := os.Stat(settings.EnvFile); err == nil {
			nodeArgs = append(nodeArgs, "--env-file", settings.EnvFile)
		}
	}
	if name == "run" && PortOpen(ctx, settings.Port) {
		return terminal.Say("→ GrigDesk уже слушает :" + settings.Port + " — откройте окно командой grigdesk-ctl open")
	}
	if name == "dev" || name == "run" {
		if code := runner.factory(ctx); code != 0 {
			return code
		}
	}
	if code := runner.dependencies(ctx); code != 0 {
		return code
	}
	switch name {
	case "deps":
		return 0
	case "dev":
		return runner.dev(ctx, server, nodeArgs)
	case "run":
		terminal.Say("→ Сервер поднят: http://localhost:" + settings.Port + " (только с этой машины)")
		args := append(nodeArgs, "src/app.ts")
		if terminal.Screen != nil {
			return runner.step(ctx, "", server, "node", args...)
		}
		return terminal.Fail(Exec(server, "node", args).Error(), 1)
	default:
		return 2
	}
}

// В режиме разработки Node отслеживает исходники сервера.
// Окно Qt запускается отдельной командой и переживает перезапуск API.
func (runner *builder) dev(ctx context.Context, server string, nodeArgs []string) int {
	runner.term.Say("→ Сервер (--watch) :" + runner.settings.Port + " · окно: grigdesk-ctl open")
	brain := runner.execute(ctx, server, "node", append(nodeArgs, "--watch", "src/app.ts")...)
	brain.Stdin, brain.Stdout, brain.Stderr = runner.term.Stdin, runner.term.Stdout, runner.term.Stderr
	brain.Env = append(brain.Env, "NODE_ENV=development")
	rc := service.ExitCode(brain.Run())
	if ctx.Err() != nil {
		return 130
	}
	return rc
}
