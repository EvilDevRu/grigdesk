package source

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
	ctlterm "grigdesk.local/tools/utilities/ctl/internal/terminal"
)

type HarnessCommand struct {
	Tag string
	Yes bool
}

var harnessTag = regexp.MustCompile(`^(latest|v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?)$`)

// ParseHarness проверяет точный тег и флаг подтверждения до подключения к серверу.
// При отсутствии тега сервер сам выбирает версию из npm.
func ParseHarness(args []string) (HarnessCommand, error) {
	var result HarnessCommand
	usage := "grigdesk-ctl deepseek install [--tag <тег>|latest] [--yes]"
	if len(args) == 0 || args[0] != "install" {
		return result, fmt.Errorf("Использование: %s", usage)
	}

	for index := 1; index < len(args); index++ {
		switch {
		case args[index] == "--yes" && !result.Yes:
			result.Yes = true
		case args[index] == "--tag" && result.Tag == "" &&
			index+1 < len(args) && len(args[index+1]) <= 100 && harnessTag.MatchString(args[index+1]):
			index++
			result.Tag = args[index]
		default:
			return HarnessCommand{}, fmt.Errorf("Использование: %s", usage)
		}
	}
	return result, nil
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

type harnessNotice struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type harnessJob struct {
	ID       string          `json:"id"`
	Status   string          `json:"status"`
	After    string          `json:"after"`
	Error    *harnessNotice  `json:"error"`
	Warnings []harnessNotice `json:"warnings"`
}

type harnessSnapshot struct {
	Active *harnessJob           `json:"active"`
	Recent map[string]harnessJob `json:"recent"`
}

const harnessAPI = "/api/providers/installations/v2"

// harnessProblem сохраняет серверный код, если API делегирует сообщение клиенту.
// Неизвестный код остаётся видимым даже без соответствующего перевода.
func harnessProblem(language i18n.CLI, code, message string) string {
	if message != "" || code == "" {
		return message
	}
	key := "deepseekInstallErrors." + code
	if translated := language.Text(key); translated != key {
		return code + " — " + translated
	}
	return code
}

// harnessRequestError применяет локализацию только к структурированным ответам API.
// Ошибки транспорта и входа возвращаются с исходным текстом.
func harnessRequestError(language i18n.CLI, err error) string {
	var problem *service.APIError
	if errors.As(err, &problem) {
		if message := harnessProblem(language, problem.Code, problem.Message); message != "" {
			return message
		}
	}
	return err.Error()
}

// DeepSeek подтверждает и запускает тот же план установки, что карточка.
// Состояние опрашивается по ID, даже если установка переходит в фон.
func DeepSeek(ctx context.Context, settings service.Settings,
	command HarnessCommand, term service.Terminal) int {
	language := i18n.CLIForEnvironment(settings.Env)
	if command.Tag == "" {
		command.Tag = "latest"
	}
	if code := confirmHarness(command, term, language); code != 0 {
		return code
	}

	api, err := service.SignIn(ctx, settings)
	if err != nil {
		return term.Fail(harnessRequestError(language, err), 1)
	}
	api.Timeout = 2 * time.Minute
	route := harnessAPI + "/deepseek/install"
	var plan struct {
		Token   string `json:"token"`
		Command string `json:"command"`
	}
	if err := api.JSON(ctx, http.MethodPost, route+"/prepare", map[string]string{"tag": command.Tag}, &plan); err != nil {
		return term.Fail(harnessRequestError(language, err), 1)
	}
	term.Say(plan.Command)
	var snapshot harnessSnapshot
	if err := api.JSON(ctx, http.MethodPost, route+"/start",
		map[string]string{"preparationToken": plan.Token}, &snapshot); err != nil {
		return term.Fail(harnessRequestError(language, err), 1)
	}
	if snapshot.Active == nil || snapshot.Active.ID == "" {
		return term.Fail(language.Text("deepseekInstallUnknown"), 1)
	}

	return waitHarness(ctx, settings, api, snapshot.Active.ID, language, term)
}

// waitHarness ждёт результат конкретного запуска и печатает предупреждения пакета.
// Отмена ожидания в терминале оставляет серверную операцию в фоне.
func waitHarness(ctx context.Context, settings service.Settings, api service.Session, id string,
	language i18n.CLI, term service.Terminal) int {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		var snapshot harnessSnapshot
		if err := api.JSON(ctx, http.MethodGet, harnessAPI+"/current", nil, &snapshot); err != nil {
			var problem *service.APIError
			if !errors.As(err, &problem) || problem.Status != http.StatusUnauthorized {
				return term.Fail(harnessRequestError(language, err), 1)
			}
			api, err = service.SignIn(ctx, settings)
			if err != nil {
				return term.Fail(harnessRequestError(language, err), 1)
			}
			if err := api.JSON(ctx, http.MethodGet, harnessAPI+"/current", nil, &snapshot); err != nil {
				return term.Fail(harnessRequestError(language, err), 1)
			}
		}
		job := snapshot.Recent["deepseek"]
		if job.ID == id {
			for _, warning := range job.Warnings {
				message := warning.Message
				if message == "" {
					message = warning.Code
				}
				term.Say(message)
			}
			if job.Status == "succeeded" {
				return term.Say(strings.ReplaceAll(language.Text("deepseekInstallDone"), "{version}", job.After))
			}
			if job.Error != nil {
				if message := harnessProblem(language, job.Error.Code, job.Error.Message); message != "" {
					return term.Fail(message, 1)
				}
			}
			return term.Fail(language.Text("deepseekInstallUnknown"), 1)
		}
		if snapshot.Active == nil || snapshot.Active.ID != id {
			return term.Fail(language.Text("deepseekInstallUnknown"), 1)
		}
		select {
		case <-ctx.Done():
			return 130
		case <-ticker.C:
		}
	}
}
