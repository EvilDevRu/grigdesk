package cleanup

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"time"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
	ctlterm "grigdesk.local/tools/utilities/ctl/internal/terminal"
)

const storageAPI = "/api/system/storage"
const foldersAPI = storageAPI + "/folders"

var operationID = regexp.MustCompile(`^[0-9a-f-]{36}$`)
var invalidReply = errors.New("storage.reply")

type sources struct {
	Format    int    `json:"format"`
	Machine   string `json:"machine"`
	DataHome  string `json:"dataHome"`
	Artifacts string `json:"artifacts"`
	Projects  []struct {
		ID    string `json:"id"`
		Title string `json:"title"`
	} `json:"projects"`
}

type folderClient struct {
	accepted string
	session  service.Session
	source   sources
	lang     i18n.CLI
	env      map[string]string
	term     service.Terminal
}

type operation struct {
	ID          string `json:"id"`
	Scope       string `json:"scope"`
	Action      string `json:"action"`
	Kind        string `json:"kind"`
	Status      string `json:"status"`
	Current     string `json:"current"`
	Processed   int    `json:"processed"`
	Scanned     int    `json:"scannedFiles"`
	Skipped     int    `json:"skipped"`
	Errors      int    `json:"errors"`
	Bytes       int64  `json:"bytes"`
	Age         int64  `json:"olderThanMs"`
	Interrupted bool   `json:"interrupted"`
	Keep        int64  `json:"keepGenerations"`
}

type page struct {
	Operation operation `json:"operation"`
	Rows      []row     `json:"rows"`
	Next      *int      `json:"next"`
}

type plan struct {
	PreviewID    string `json:"previewId"`
	Action       string `json:"action"`
	IDs          []int  `json:"ids"`
	Confirmation string `json:"confirmation,omitempty"`
	AcceptLoss   bool   `json:"acceptLoss,omitempty"`
}

type estimate struct {
	Reclaimable  *int64 `json:"reclaimable"`
	Confirmation string `json:"confirmation"`
}

// sameDirectory сверяет физические корни. Совпадения порта недостаточно,
// если на машине есть несколько установок с разными каталогами данных.
func sameDirectory(local, remote string) bool {
	if !filepath.IsAbs(local) || !filepath.IsAbs(remote) {
		return false
	}
	left, err := os.Stat(local)
	if err != nil || !left.IsDir() {
		return false
	}
	right, err := os.Stat(remote)
	return err == nil && os.SameFile(left, right)
}

// connect получает короткую сессию окна и проверяет версию контракта.
// Для старого или недоступного сервера локального пути удаления нет.
func connect(ctx context.Context, settings service.Settings, term service.Terminal) (*folderClient, error) {
	if settings.Registered == "remote" {
		return nil, errors.New("storage.offline")
	}
	session, err := service.SignIn(ctx, settings)
	if err != nil {
		return nil, errors.New("storage.offline")
	}
	session.Timeout = 30 * time.Second
	client := &folderClient{
		session: session, env: settings.Env, term: term, lang: i18n.CLIForEnvironment(settings.Env),
	}
	if err := client.request(ctx, http.MethodGet, foldersAPI, nil, &client.source); err != nil {
		return nil, err
	}
	source := client.source
	if source.Format != 1 || source.Projects == nil || !filepath.IsAbs(source.Artifacts) ||
		filepath.Clean(source.Artifacts) == "/" {
		return nil, invalidReply
	}
	expected := settings.Env["GRIGDESK_ARTIFACTS_DIR"]
	if !sameDirectory(settings.DataHome, source.DataHome) ||
		expected != "" && !sameDirectory(expected, source.Artifacts) {
		return nil, errors.New("storage.rootMismatch")
	}
	for _, project := range source.Projects {
		if !projectID.MatchString(project.ID) {
			return nil, invalidReply
		}
	}
	return client, nil
}

// request возвращает только известные причины протокола. Заголовки, cookie,
// технические подробности ошибки и произвольный текст сервера не печатаются.
func (client *folderClient) request(ctx context.Context, method, url string, body, result any) error {
	err := client.session.JSON(ctx, method, url, body, result)
	if err == nil {
		return nil
	}
	var api *service.APIError
	if errors.As(err, &api) {
		switch api.Code {
		case "busy", "changed", "stale-preview", "unsafe-root", "invalid-selection", "unknown-project":
			return errors.New("storage." + api.Code)
		}
		switch api.Status {
		case 401, 403:
			return errors.New("storage.session")
		case 404:
			if url == foldersAPI {
				return errors.New("storage.unsupported")
			}
			return errors.New("storage.stale-preview")
		}
	}
	return invalidReply
}

// start не повторяет POST при потере ответа. До ожидания отчёта проверяется
// идентификатор, чтобы он не мог поменять маршрут запроса с cookie.
func (client *folderClient) start(ctx context.Context, route string, body any) (string, error) {
	var result struct {
		ID string `json:"operationId"`
	}
	if err := client.request(ctx, http.MethodPost, foldersAPI+route, body, &result); err != nil {
		return "", err
	}
	if !operationID.MatchString(result.ID) {
		return "", invalidReply
	}
	return result.ID, nil
}

// release снимает только собственный просмотр, включая выход по Ctrl+C.
// Ошибка освобождения не меняет результата. У сервера также есть срок действия снимка.
func (client *folderClient) release(id string) {
	if client.accepted == id {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = client.request(ctx, http.MethodPost, foldersAPI+"/release", map[string]string{"previewId": id}, nil)
}

// read ждёт окончания сортировки и только затем собирает страницы снимка.
// Ошибка посередине никогда не превращает усечённый список в полный выбор.
func (client *folderClient) read(ctx context.Context, id, kind string, rules options) (page, error) {
	progress := ctlterm.NewProgress(client.term.Stderr, client.env, !rules.json)
	defer progress.Close()
	label := client.lang.Text("cleanup.progress.scan")
	if kind == "cleanup" {
		label = client.lang.Text("storage.actions." + rules.action)
	}
	progress.Update(label, "", 0, 0)
	rows := make([]row, 0)
	for {
		var part page
		url := storageAPI + "/operations/" + id + "?offset=" + strconv.Itoa(len(rows))
		if err := client.request(ctx, http.MethodGet, url, nil, &part); err != nil {
			return page{}, err
		}
		op := part.Operation
		if op.ID != id || op.Kind != kind || op.Scope != rules.scope || part.Rows == nil ||
			op.Interrupted != rules.interrupted ||
			rules.interrupted && op.Age != max(interruptedMinMS, rules.age) ||
			kind == "preview" && op.Action != rules.previewAction() ||
			kind == "cleanup" && op.Action != rules.action {
			return page{}, invalidReply
		}
		if op.Status == "working" && len(rows) == 0 {
			detail := service.Printable(op.Current)
			if op.Scanned > 0 {
				detail = strconv.Itoa(op.Scanned) + "  " + detail
			}
			progress.Update(label, detail, op.Processed, 0)
			select {
			case <-ctx.Done():
				return page{}, ctx.Err()
			case <-time.After(300 * time.Millisecond):
				continue
			}
		}
		if op.Status != "done" && op.Status != "partial" && op.Status != "error" && op.Status != "interrupted" {
			return page{}, invalidReply
		}
		rows = append(rows, part.Rows...)
		if part.Next == nil {
			if len(rows) != op.Processed || op.Bytes < 0 || op.Skipped < 0 || op.Errors < 0 ||
				op.Skipped+op.Errors > op.Processed {
				return page{}, invalidReply
			}
			return page{Operation: op, Rows: rows}, nil
		}
		if *part.Next != len(rows) || len(part.Rows) == 0 || len(rows) >= op.Processed {
			return page{}, invalidReply
		}
	}
}

// estimate отправляет только номера строк своего просмотра. Вычисление объёма
// с учётом общих блоков и подготовка кода выполняются на сервере.
func (client *folderClient) estimate(ctx context.Context, choice plan) (estimate, error) {
	var result estimate
	if err := client.request(ctx, http.MethodPost, foldersAPI+"/estimate", choice, &result); err != nil {
		return estimate{}, err
	}
	if result.Reclaimable == nil || *result.Reclaimable < 0 || !confirmation.MatchString(result.Confirmation) {
		return estimate{}, invalidReply
	}
	return result, nil
}
