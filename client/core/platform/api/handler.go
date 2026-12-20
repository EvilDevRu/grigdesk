// Package api описывает границу вызовов модулей. Формат аргументов
// и тип возвращаемых строк определяет каждый модуль при регистрации.
package api

import (
	"context"
	"encoding/json"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

type Handler func(context.Context, int, json.RawMessage) any

type Page[T any] struct {
	Rows  T      `json:"rows"`
	Error string `json:"error,omitempty"`
}

type Failure struct {
	Error string `json:"error"`
}

// Bind разбирает запрос только после выбора модуля. Появление нового поля
// у одного обработчика не меняет типы команд и ответов остальных разделов.
func Bind[Q, R any](handle func(context.Context, int, Q) R) Handler {
	return BindTimed(handle, func(Q) time.Duration {
		return 15 * time.Second
	})
}

// BindTimed применяет срок, который определяет владелец команды.
// Срок вычисляется по разобранным данным и не передаётся из QML.
func BindTimed[Q, R any](handle func(context.Context, int, Q) R, timeout func(Q) time.Duration) Handler {
	return func(ctx context.Context, port int, raw json.RawMessage) any {
		var query Q
		if json.Unmarshal(raw, &query) != nil {
			return Failure{Error: "invalid"}
		}
		bounded, cancel := context.WithTimeout(ctx, timeout(query))
		defer cancel()
		return handle(bounded, port, query)
	}
}

// List допускает только загрузку списка. Команду с другим назначением
// отклоняем до запроса к локальному серверу, включая автономный режим.
func List[T any](load func(context.Context, int) Page[T]) Handler {
	return Bind(func(ctx context.Context, port int, q struct{ Kind string }) Page[T] {
		if q.Kind != "list" {
			return Page[T]{Error: "invalid"}
		}
		return load(ctx, port)
	})
}

// Read выбирает источник до разбора ответа. Пример и локальный сервер
// проходят одинаковую проверку, сетевой отказ не подменяется примером.
func Read(ctx context.Context, port int, path string, demo []byte, target any) string {
	body := demo
	if port != 0 {
		raw, failure := transport.Get(ctx, port, path)
		if failure != "" {
			return failure
		}
		body = raw
	}
	if json.Unmarshal(body, target) != nil {
		return "invalid"
	}
	return ""
}
