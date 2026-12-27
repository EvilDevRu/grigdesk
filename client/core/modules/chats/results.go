package chats

import (
	"context"
	"encoding/json"
	"io"
	"net/url"
	"path"
	"strings"
	"unicode"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
	shared "grigdesk.local/tools/shared/chat"
)

const (
	resultPageLimit = 40
	resultDocLimit  = 20 << 20
)

// ResultInfo — подтверждённые сервером сведения о подготовленном файле.
// Содержимое здесь отсутствует: карточка показывает имя, тип и размер.
type ResultInfo struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Size      int64  `json:"size"`
	SizeKnown bool   `json:"sizeKnown"`
	Available bool   `json:"available"`
	Error     string `json:"error,omitempty"`
}

// ResultPath проверяет ссылку на подготовленный файл для разметки Qt.
func ResultPath(source, label string) string {
	return chat.ResultPath(source, label)
}

// ResultContent — содержимое текстового документа по явному нажатию.
type ResultContent struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Size    int64  `json:"size"`
	Content string `json:"content"`
}

type resolvedDocument struct {
	Ref struct {
		Source string `json:"source"`
		Path   string `json:"path"`
	} `json:"ref"`
	Name   string `json:"name"`
	Format string `json:"format"`
	Size   *int64 `json:"size"`
}

// validResultPath проверяет абсолютный нормализованный путь без служебных
// сегментов. Принадлежность разговору проверяет сервер по папкам запусков.
func validResultPath(value string) bool {
	if value == "" || len(value) > 4096 || !path.IsAbs(value) || path.Clean(value) != value ||
		strings.ContainsAny(value, "\\") || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return false
	}
	for _, part := range strings.Split(value, "/") {
		if part == ".." || part == ".git" || part == ".state" {
			return false
		}
	}
	return true
}

// documentRequest отправляет resolve старого API с областью конкретного чата.
func documentRequest(ctx context.Context, port int, chatID, value string) ([]byte, string) {
	body, _ := json.Marshal(object{"path": value, "scope": "chat:" + chatID})
	var problem transport.Problem
	data, failure := transport.Exchange(ctx, port, "POST", "/api/documents/resolve", body,
		transport.Options{MIME: "application/json", Problem: &problem})
	if failure != "" {
		if problem.StatusCode != 0 && failure != "largeFile" {
			return nil, "unavailable"
		}
		return nil, failure
	}
	return data, ""
}

// resolveDocument получает стабильную ссылку на текстовый документ.
func resolveDocument(ctx context.Context, port int, chatID, value string) (resolvedDocument, string) {
	var result resolvedDocument
	data, failure := documentRequest(ctx, port, chatID, value)
	if failure != "" {
		return result, failure
	}
	if json.Unmarshal(data, &result) != nil || result.Ref.Source == "" || result.Ref.Path == "" ||
		result.Format == "" {
		return result, "unavailable"
	}
	return result, ""
}

// resultMeta собирает метаданные всех ссылок одного сообщения. Текстовые
// документы идут через документы, остальные — через защищённый маршрут чата.
func resultMeta(ctx context.Context, port int, q Query) Page {
	page := Page{ChatID: q.ChatID}
	if !chat.ValidID(q.ChatID) || len(q.Paths) == 0 || len(q.Paths) > resultPageLimit {
		return Page{Error: "invalid"}
	}
	seen := make(map[string]bool, len(q.Paths))
	remoteIndex := make(map[string]int)
	var remote []string
	for _, value := range q.Paths {
		if !validResultPath(value) {
			page.Results = append(page.Results, ResultInfo{Path: value, Error: "unavailable"})
			continue
		}
		if seen[value] {
			continue
		}
		seen[value] = true

		result := ResultInfo{Path: value, Name: path.Base(value), Error: "unavailable"}
		if port == 0 {
			page.Results = append(page.Results, result)
			continue
		}

		kind := shared.ResultKind(value)
		if kind == "markdown" || kind == "text" {
			result.Kind = kind
			resolved, failure := resolveDocument(ctx, port, q.ChatID, value)
			result.Error = failure
			if failure == "" {
				result.Available = true
				result.Name = resolved.Name
				result.Kind = resolved.Format
				if resolved.Size != nil {
					result.Size = *resolved.Size
					result.SizeKnown = true
				}
			}
		} else {
			remoteIndex[value] = len(page.Results)
			remote = append(remote, value)
		}
		page.Results = append(page.Results, result)
	}
	if len(remote) > 0 {
		for _, result := range batchMeta(ctx, port, q.ChatID, remote) {
			if index, ok := remoteIndex[result.Path]; ok {
				page.Results[index] = result
			}
		}
	}
	return page
}

// batchMeta читает метаданные нетекстовых файлов одним запросом чата.
func batchMeta(ctx context.Context, port int, chatID string, paths []string) []ResultInfo {
	body, _ := json.Marshal(object{"paths": paths})
	var problem transport.Problem
	data, failure := transport.Exchange(ctx, port, "POST",
		"/api/chat/"+chatID+"/results/meta", body,
		transport.Options{MIME: "application/json", Problem: &problem})
	if failure != "" {
		code := failure
		if problem.StatusCode != 0 {
			code = "unavailable"
		}
		result := make([]ResultInfo, 0, len(paths))
		for _, value := range paths {
			result = append(result, ResultInfo{
				Path: value, Name: path.Base(value), Error: code,
			})
		}
		return result
	}
	var response struct {
		Files []struct {
			Path      string `json:"path"`
			Name      string `json:"name"`
			Kind      string `json:"kind"`
			Size      int64  `json:"size"`
			Available bool   `json:"available"`
			Error     string `json:"error"`
		} `json:"files"`
	}
	if json.Unmarshal(data, &response) != nil {
		result := make([]ResultInfo, 0, len(paths))
		for _, value := range paths {
			result = append(result, ResultInfo{
				Path: value, Name: path.Base(value), Error: "unavailable",
			})
		}
		return result
	}
	result := make([]ResultInfo, 0, len(response.Files))
	for _, file := range response.Files {
		result = append(result, ResultInfo{
			Path:      file.Path,
			Name:      file.Name,
			Kind:      file.Kind,
			Size:      file.Size,
			SizeKnown: file.Available,
			Available: file.Available,
			Error:     file.Error,
		})
	}
	return result
}

// resultText читает полный текст документа только по нажатию пользователя.
func resultText(ctx context.Context, port int, q Query) Page {
	if port == 0 || !chat.ValidID(q.ChatID) || !validResultPath(q.Path) {
		return Page{Error: "invalid"}
	}
	kind := shared.ResultKind(q.Path)
	if kind != "markdown" && kind != "text" {
		return Page{ChatID: q.ChatID, Error: "invalid"}
	}
	resolved, failure := resolveDocument(ctx, port, q.ChatID, q.Path)
	if failure != "" {
		return Page{ChatID: q.ChatID, Error: failure}
	}
	args := url.Values{}
	args.Set("source", resolved.Ref.Source)
	args.Set("path", resolved.Ref.Path)
	var problem transport.Problem
	data, failure := transport.Exchange(ctx, port, "GET", "/api/documents/file?"+args.Encode(), nil,
		transport.Options{Problem: &problem, Limit: resultDocLimit})
	if failure != "" {
		if problem.StatusCode != 0 && failure != "largeFile" {
			return Page{ChatID: q.ChatID, Error: "unavailable"}
		}
		return Page{ChatID: q.ChatID, Error: failure}
	}
	var response struct {
		Name    string `json:"name"`
		Format  string `json:"format"`
		Size    int64  `json:"size"`
		Content string `json:"content"`
	}
	if json.Unmarshal(data, &response) != nil {
		return Page{ChatID: q.ChatID, Error: "unavailable"}
	}
	if int64(len(response.Content)) > resultDocLimit {
		return Page{ChatID: q.ChatID, Error: "largeFile"}
	}
	name := response.Name
	if name == "" {
		name = resolved.Name
	}
	format := response.Format
	if format == "" {
		format = resolved.Format
	}
	return Page{ChatID: q.ChatID, Result: &ResultContent{
		Path:    q.Path,
		Name:    name,
		Kind:    format,
		Size:    int64(len(response.Content)),
		Content: response.Content,
	}}
}

// resultLimit ограничивает объём результата по виду файла на стороне клиента.
func resultLimit(kind string) int64 {
	switch kind {
	case "image":
		return 10_000_000
	case "audio":
		return 256 << 20
	case "video":
		return 1 << 30
	default:
		return 128 << 20
	}
}

// resultMIME перечисляет допустимые типы ответа для расширения файла.
func resultMIME(value, kind string) []string {
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(value), "."))
	switch kind {
	case "pdf":
		return []string{"application/pdf"}
	case "docx":
		return []string{"application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
	case "xlsx":
		return []string{"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}
	case "csv":
		return []string{"text/csv"}
	case "json":
		return []string{"application/json"}
	case "zip":
		return []string{"application/zip"}
	case "image":
		switch ext {
		case "png":
			return []string{"image/png"}
		case "jpg", "jpeg":
			return []string{"image/jpeg"}
		case "gif":
			return []string{"image/gif"}
		case "webp":
			return []string{"image/webp"}
		}
	case "audio":
		value := shared.AudioMIME(value)
		if value != "" {
			return []string{value}
		}
	case "video":
		if ext == "webm" {
			return []string{"video/webm", "audio/webm"}
		}
		value := shared.VideoMIME(value)
		if value != "" {
			return []string{value}
		}
	}
	return nil
}

func mimeAllowed(kind string, allowed []string) bool {
	for _, value := range allowed {
		if value == kind {
			return true
		}
	}
	return false
}

// DownloadResult пишет подготовленный файл в дескриптор, открытый окном.
// Текстовые документы читаются старым API документов, остальные — потоком
// защищённого маршрута чата с проверкой типа и размера.
func DownloadResult(ctx context.Context, port int, chatID, value string, out io.Writer) string {
	if port == 0 || !chat.ValidID(chatID) || !validResultPath(value) {
		return "invalid"
	}
	kind := shared.ResultKind(value)
	if kind == "" {
		return "invalid"
	}
	if kind == "markdown" || kind == "text" {
		resolved, failure := resolveDocument(ctx, port, chatID, value)
		if failure != "" {
			return failure
		}
		args := url.Values{}
		args.Set("source", resolved.Ref.Source)
		args.Set("path", resolved.Ref.Path)
		var problem transport.Problem
		data, failure := transport.Exchange(ctx, port, "GET", "/api/documents/file?"+args.Encode(), nil,
			transport.Options{Problem: &problem, Limit: resultDocLimit})
		if failure != "" {
			if problem.StatusCode != 0 && failure != "largeFile" {
				return "expired"
			}
			return failure
		}
		var response struct {
			Content string `json:"content"`
		}
		if json.Unmarshal(data, &response) != nil {
			return "invalid"
		}
		content := []byte(response.Content)
		if int64(len(content)) > resultDocLimit {
			return "largeFile"
		}
		if written, err := out.Write(content); err != nil || written != len(content) {
			return "incompleteDownload"
		}
		return ""
	}
	body, _ := json.Marshal(object{"path": value})
	allowed := resultMIME(value, kind)
	limit := resultLimit(kind)
	if len(allowed) == 0 {
		return "invalid"
	}
	return transport.Binary(ctx, port, "/api/chat/"+chatID+"/results/file", body,
		func(mime string, size int64, src io.Reader) string {
			if size < 0 || size > limit || !mimeAllowed(mime, allowed) {
				return "invalid"
			}
			written, err := io.Copy(out, io.LimitReader(src, size+1))
			if err != nil || written != size || ctx.Err() != nil {
				return "incompleteDownload"
			}
			return ""
		})
}
