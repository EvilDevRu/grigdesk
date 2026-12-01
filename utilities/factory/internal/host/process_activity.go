package host

import (
	"context"
	"fmt"
	"os"
	"time"
)

const (
	RunnerIdleTimeout    = "runner_idle_timeout"
	RunnerTimeoutCeiling = "runner_timeout_ceiling"
)

type ProcessTimeout struct {
	ReasonCode string
	Elapsed    time.Duration
}

// Error показывает измеренный простой или достигнутый общий потолок.
// Один текст используется для журнала этапов и хеша причины в lifecycle.
func (e *ProcessTimeout) Error() string {
	duration := formatActivityDuration(e.Elapsed)
	if e.ReasonCode == RunnerIdleTimeout {
		return "простой " + duration + " без событий"
	}
	return "достигнут общий потолок времени " + duration
}

// formatActivityDuration сохраняет секунды измерения даже для длинного простоя.
// Дробные секунды нужны для коротких порогов, используемых автономными проверками.
func formatActivityDuration(elapsed time.Duration) string {
	if elapsed < time.Second {
		return fmt.Sprintf("%d мс", elapsed.Milliseconds())
	}
	minutes := int64(elapsed / time.Minute)
	seconds := int64(elapsed / time.Second % 60)
	if minutes == 0 {
		return fmt.Sprintf("%d с", seconds)
	}
	if seconds == 0 {
		return fmt.Sprintf("%d мин", minutes)
	}
	return fmt.Sprintf("%d мин %d с", minutes, seconds)
}

// watchProcessActivity запускается после допуска процесса во владении хоста.
// Потолок действует независимо от записей, таймер простоя продлевает только изменение журнала.
func watchProcessActivity(parent context.Context, spec Process) (context.Context, func()) {
	ctx := parent
	finishCeiling := func() {}
	if spec.Ceiling > 0 {
		ctx, finishCeiling = context.WithTimeoutCause(ctx, spec.Ceiling, &ProcessTimeout{
			ReasonCode: RunnerTimeoutCeiling, Elapsed: spec.Ceiling,
		})
	}
	if spec.IdleTimeout <= 0 {
		return ctx, finishCeiling
	}

	ctx, cancel := context.WithCancelCause(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		watchIdle(ctx, cancel, spec.IdleTimeout, spec.ActivityLogs)
	}()
	return ctx, func() {
		cancel(nil)
		finishCeiling()
		<-done
	}
}

type activityStamp struct {
	size     int64
	modified time.Time
}

// watchIdle проверяет уже открытые принимающие файлы, сохраняя их identity.
// Время последнего наблюдения монотонно, поэтому перевод часов не меняет таймаут.
func watchIdle(ctx context.Context, cancel context.CancelCauseFunc, idle time.Duration, logs []*os.File) {
	last := time.Now()
	stamps := make([]activityStamp, len(logs))
	for i, file := range logs {
		if info, err := file.Stat(); err == nil {
			stamps[i] = activityStamp{size: info.Size(), modified: info.ModTime()}
		}
	}
	ticker := time.NewTicker(max(time.Nanosecond, min(idle/4, time.Second)))
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			now := time.Now()
			for i, file := range logs {
				if info, err := file.Stat(); err == nil {
					stamp := activityStamp{size: info.Size(), modified: info.ModTime()}
					if stamp != stamps[i] {
						stamps[i], last = stamp, now
					}
				}
			}
			if elapsed := now.Sub(last); elapsed >= idle {
				cancel(&ProcessTimeout{ReasonCode: RunnerIdleTimeout, Elapsed: elapsed})
				return
			}
		}
	}
}
