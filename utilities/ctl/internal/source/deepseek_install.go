package source

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
	ctlterm "grigdesk.local/tools/utilities/ctl/internal/terminal"
)

type HarnessCommand struct {
	Action string
	Tag    string
	Yes    bool
}

var harnessTag = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$`)

// ParseHarness разбирает команду до открытия checkout или каталога данных.
// Флаги установки не применяются к отдельной операции очистки.
func ParseHarness(args []string) (HarnessCommand, error) {
	var result HarnessCommand
	usage := "grigdesk-ctl deepseek install [--tag <тег>|latest] [--yes] | grigdesk-ctl deepseek prune"
	if len(args) == 1 && args[0] == "prune" {
		return HarnessCommand{Action: "prune"}, nil
	}
	if len(args) == 0 || args[0] != "install" {
		return result, fmt.Errorf("Использование: %s", usage)
	}

	result.Action = "install"
	for index := 1; index < len(args); index++ {
		switch {
		case args[index] == "--yes" && !result.Yes:
			result.Yes = true
		case args[index] == "--tag" && result.Tag == "" &&
			index+1 < len(args) && harnessTag.MatchString(args[index+1]):
			index++
			result.Tag = args[index]
		default:
			return HarnessCommand{}, fmt.Errorf("Использование: %s", usage)
		}
	}
	return result, nil
}

// harnessPinnedTag читает закреплённую поставку именно текущего checkout.
// Собственный тег команды проверяется парсером до файловых эффектов.
func harnessPinnedTag(root string) (string, error) {
	file := filepath.Join(root, "server", "deepseek-distribution.json")
	content, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	var pin struct {
		Format     int    `json:"format"`
		Repository string `json:"repository"`
		Tag        string `json:"tag"`
	}
	if err := json.Unmarshal(content, &pin); err != nil || pin.Format != 1 ||
		pin.Repository == "" || !harnessTag.MatchString(pin.Tag) || pin.Tag == "latest" {
		return "", fmt.Errorf("Некорректная закреплённая поставка в deepseek-distribution.json")
	}
	return pin.Tag, nil
}

// confirmHarness использует выбор меню или подтверждение с клавиатуры.
// В конвейере согласие задаётся явно через --yes, без чтения stdin.
func confirmHarness(command HarnessCommand, term service.Terminal, language i18n.CLI) int {
	if command.Yes {
		return 0
	}
	question := strings.ReplaceAll(language.Text("deepseekInstallPrompt"), "{tag}", command.Tag)
	if term.Choose != nil {
		choice, err := term.Choose(ctlterm.Choice{
			Title:   question,
			Options: []string{language.Text("deepseekInstallCancel"), language.Text("deepseekInstall")},
		})
		if err != nil || choice != 1 {
			return 130
		}
		return 0
	}
	if !ctlterm.IsTTY(term.Stdin) || !ctlterm.IsTTY(term.Stdout) {
		return term.Fail(language.Text("deepseekInstallRequiresYes"), 2)
	}

	term.Say(question + " [y/N]")
	answer, _ := bufio.NewReader(term.Stdin).ReadString('\n')
	switch strings.ToLower(strings.TrimSpace(answer)) {
	case "y", "yes", "д", "да":
		return 0
	default:
		return 130
	}
}

// DeepSeek получает готовый выпуск во временный каталог и передаёт его установщику.
// Резерв, допуск GLM и атомарная публикация остаются в общем установщике сервера.
func DeepSeek(ctx context.Context, settings service.Settings,
	command HarnessCommand, term service.Terminal) int {
	root := settings.Root
	server := filepath.Join(root, "server")
	runtime := filepath.Join(settings.DataHome, "runtimes", "deepseek")
	language := i18n.CLIForEnvironment(settings.Env)
	runner := &builder{settings: settings, term: term, lang: language}

	if command.Action == "prune" {
		return runner.step(ctx, "", root, "npm", "--prefix", server, "run", "--silent",
			"deepseek:prune", "--", "--cache-dir", runtime)
	}

	pin, err := harnessPinnedTag(root)
	if err != nil {
		return term.Fail(err.Error(), 1)
	}
	if command.Tag == "" {
		command.Tag = pin
	}
	if code := confirmHarness(command, term, language); code != 0 {
		return code
	}

	helper := filepath.Join(server, "scripts", "ctlBuild.mts")
	mode := runner.execute(ctx, root, "node", helper, "glm-mode", settings.EnvFile)
	mode.Stderr = term.Stderr
	output, err := mode.Output()
	if err != nil {
		return service.ExitCode(err)
	}
	glm := strings.TrimSpace(string(output))
	if glm != "api" && glm != "coding-plan" {
		return term.Fail(language.Text("deepseekInstallInvalidMode"), 1)
	}

	cache := settings.Env["XDG_CACHE_HOME"]
	if !filepath.IsAbs(cache) {
		cache = filepath.Join(settings.Home, ".cache")
	}
	cache = filepath.Join(cache, "grigdesk", "deepseek-downloads")
	if err := os.MkdirAll(cache, 0o700); err != nil {
		return term.Fail(err.Error(), 1)
	}
	stage, err := os.MkdirTemp(cache, "install-")
	if err != nil {
		return term.Fail(err.Error(), 1)
	}
	defer os.RemoveAll(stage)

	fetch := filepath.Join(server, "scripts", "fetchDeepSeekRelease.mts")
	if code := runner.step(ctx, "", root, "node", fetch,
		"--tag", command.Tag, "--out-dir", stage); code != 0 {
		return code
	}

	target := filepath.Join(root, "bin", "deepseek")
	code := runner.step(ctx, "", root, "npm", "--prefix", server, "run", "--silent", "deepseek:install", "--",
		"--binary", filepath.Join(stage, "deepseek"), "--target", target,
		"--host-contract", filepath.Join(server, "deepseek-host-contract.json"),
		"--releases-dir", filepath.Join(runtime, "releases"), "--glm-mode", glm)
	if code != 0 {
		return code
	}

	return term.Say(strings.ReplaceAll(language.Text("deepseekInstallDone"), "{path}", target))
}
