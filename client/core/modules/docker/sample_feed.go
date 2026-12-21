package docker

import (
	"fmt"
	"time"
)

// Демонстрация работает в памяти и тоже прерывает ожидание по отмене.
// Исторические замеры есть только в примере. При подключении к серверу
// заполняем график исключительно с момента подписки.
func (f *Feed) demo() packet {
	if f.sent {
		period := time.Duration(f.query.Interval) * time.Second
		if f.query.Kind == "logs" {
			period = 15 * time.Second
		}
		select {
		case <-f.ctx.Done():
			return packet{End: true}
		case <-time.After(period):
		}
	}
	sample.Lock()
	defer sample.Unlock()
	first := !f.sent
	f.sent = true

	if sample.anchor.IsZero() {
		sample.anchor = time.Now().Truncate(3 * time.Second)
	}
	if f.query.Kind == "logs" {
		for _, c := range sample.Containers {
			if c.ID == f.query.ID {
				return sample.journal(c, first)
			}
		}
		return packet{Error: "expired"}
	}

	var data packet
	last := int(time.Since(sample.anchor) / (3 * time.Second))
	from := last
	if first {
		from -= 40
	}
	for i := from; i <= last; i++ {
		data.Samples = append(data.Samples, sample.reading(i, f.query.IDs))
	}
	return data
}

// Масштаб кривой задаёт профиль сервиса. Одно и то же абсолютное
// время даёт одинаковую точку и при повторном открытии карточки.
func (e *example) reading(index int, ids []string) snapshot {
	at := e.anchor.Add(time.Duration(index) * 3 * time.Second)
	pos := (index + 40) % len(e.CPU)
	values := make(map[string]point)
	for _, id := range ids {
		s, ok := e.info[id]
		if !ok {
			continue
		}
		cpu, ram := e.CPU[pos], e.Memory[pos]
		if s.Name != "atlas-api" {
			cpu *= max(s.CPU, 0.2) / 12.4
			ram = max(s.Memory, 16) * ram / 248
		}
		values[id] = point{
			CPU:    cpu,
			Memory: ram * mib,
		}
	}
	return snapshot{at.UnixMilli(), values}
}

// После начальной истории отдаём только новые сообщения. Для
// остановленного контейнера начальный пакет сразу завершает поток.
func (e *example) journal(c container, first bool) packet {
	var result packet
	add := func(at time.Time, text string) {
		row := parseLine("stdout", text)
		row.At = at.UnixMilli()
		result.Lines = append(result.Lines, row)
	}
	if first {
		if c.Name == "atlas-api" {
			for _, r := range e.Logs {
				add(e.anchor.Add(-time.Duration(r.Ago)*time.Second), r.Text)
			}
		} else {
			add(e.anchor.Add(-time.Minute), "INFO "+c.Name+" · "+c.Image)
			add(e.anchor.Add(-15*time.Second), fmt.Sprintf("INFO %s · %s", c.Name, c.State))
		}
	} else {
		add(time.Now(), "INFO "+c.Name+" · "+c.State)
	}
	result.End = c.State == "exited"
	return result
}
