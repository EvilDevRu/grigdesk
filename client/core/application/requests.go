package application

import (
	"context"
	"sync"
	"sync/atomic"
)

type request struct {
	ctx    context.Context
	cancel context.CancelFunc
}

var sequence atomic.Uint64
var requests sync.Map

// Begin резервирует номер до запуска рабочего потока Qt. Даже если окно
// успело уйти с доски до старта потока, отменённый запрос уже не начнётся.
func Begin() uint64 {
	ctx, cancel := context.WithCancel(context.Background())
	id := sequence.Add(1)
	requests.Store(id, request{ctx: ctx, cancel: cancel})
	return id
}

// Cancel идемпотентен. Уход с экрана и завершение HTTP вправе одновременно
// освободить одну операцию, не затронув следующий запрос той же очереди.
func Cancel(id uint64) {
	if value, ok := requests.LoadAndDelete(id); ok {
		value.(request).cancel()
	}
}

// Read получает зарегистрированный контекст. В Qt хранится только номер,
// указатели Go и данные подключения через границу потоков не передаются.
func Read(id uint64, port int, raw []byte) []byte {
	value, ok := requests.Load(id)
	if !ok {
		return []byte(`{"error":"expired"}`)
	}
	defer Cancel(id)
	return dispatch(value.(request).ctx, port, raw)
}
