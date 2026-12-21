package terminal

import (
	"io"
	"strings"
	"sync"
	"unicode"
)

// Демо имитирует лишь вывод нескольких команд. Пользовательская строка
// никогда не передаётся оболочке, процессу или сетевому клиенту.
type Console struct {
	sync.Mutex
	user, host, label string
	prompt            string
	input             []rune
	output            []byte
	start             int
	wake              chan struct{}
	closed            bool
}

type viewer struct {
	*Console
	exit   func()
	offset int
	stop   chan struct{}
}

// При первом входе показываем короткий пример вывода и приглашение.
// Маркеры цвета проходят тот же разбор, что и данные настоящего терминала.
func NewConsole(user, host, label string) *Console {
	prompt := "\x1b[1;36m" + user + "@" + strings.Split(host, ".")[0] + "\x1b[0m \x1b[34m~\x1b[0m $ "
	welcome := "\x1b[90mGrigDesk · demo · help\x1b[0m\r\n\r\n" + prompt
	welcome += "uptime\r\n 09:42:18  up 12 days,  1 user\r\n load: 0.21, 0.16, 0.11\r\n\r\n"
	welcome += prompt + "status\r\n\x1b[32m●\x1b[0m " + label + "  \x1b[32mactive\x1b[0m\r\n"
	welcome += "  PID     2184\r\n  Memory  124 MB\r\n  Uptime  3h 16m\r\n\r\n" + prompt
	return &Console{
		user:   user,
		host:   host,
		label:  label,
		prompt: prompt,
		output: []byte(welcome),
		wake:   make(chan struct{}),
	}
}

// Для каждого присоединения свой указатель в журнале. Выход из оболочки
// обрабатывает владелец, который управляет списком своих сеансов.
func (c *Console) Attach(exit func()) Stream {
	return &viewer{
		Console: c,
		stop:    make(chan struct{}),
		exit:    exit,
	}
}

// Завершение консоли будит всех читателей. В отличие от отключения
// одного окна, следующие попытки чтения этой консоли получат EOF.
func (c *Console) Finish() {
	c.Lock()
	defer c.Unlock()
	if !c.closed {
		c.closed = true
		close(c.wake)
	}
}

func (v *viewer) Interrupt() {
	close(v.stop)
}

// Ожидание не держит блокировку. Остановка чтения, новые данные и закрытие
// сессии будят наблюдателя без периодического опроса из интерфейса.
func (v *viewer) Read(buf []byte) (int, error) {
	for {
		v.Lock()
		v.offset = max(v.offset, v.start)
		n := copy(buf, v.output[v.offset-v.start:])
		v.offset += n
		closed, wake := v.closed, v.wake
		v.Unlock()

		if n > 0 {
			return n, nil
		}
		if closed {
			return 0, io.EOF
		}
		select {
		case <-v.stop:
			return 0, io.EOF
		case <-wake:
		}
	}
}

// Ввод в примере ограничен одной строкой. Команда exit завершает сессию
// после освобождения блокировки, как выход из реальной оболочки.
func (v *viewer) Send(f Frame) error {
	if f.Type == "resize" {
		return nil
	}
	v.Lock()
	if v.closed {
		v.Unlock()
		return io.ErrClosedPipe
	}

	exit := false
	for _, ch := range f.Data {
		switch ch {
		case '\r', '\n':
			cmd := strings.TrimSpace(string(v.input))
			v.input = nil
			v.output = append(v.output, "\r\n"...)
			if cmd == "exit" {
				exit = true
			} else {
				v.output = append(v.output, v.answer(cmd)...)
				v.output = append(v.output, v.prompt...)
			}
		case '\b', 127:
			if n := len(v.input); n > 0 {
				v.input = v.input[:n-1]
				v.output = append(v.output, "\b \b"...)
			}
		case 3:
			v.input = nil
			v.output = append(v.output, "^C\r\n"+v.prompt...)
		default:
			if unicode.IsPrint(ch) && len(v.input) < 4096 {
				v.input = append(v.input, ch)
				v.output = append(v.output, string(ch)...)
			}
		}
		if exit {
			break
		}
	}

	if excess := len(v.output) - 256*1024; excess > 0 {
		v.start += excess
		v.output = v.output[excess:]
	}
	close(v.wake)
	v.wake = make(chan struct{})
	v.Unlock()
	if exit {
		v.exit()
	}
	return nil
}

// Фиксированный набор ответов помогает проверить обмен текстом с чатом.
// Для неизвестной команды выводим список примеров без запуска процессов.
func (c *Console) answer(cmd string) string {
	switch cmd {
	case "":
		return ""
	case "clear":
		return "\x1b[2J\x1b[H"
	case "whoami":
		return c.user + "\r\n"
	case "hostname":
		return c.host + "\r\n"
	case "pwd":
		return "/home/" + c.user + "\r\n"
	case "uptime":
		return "up 12 days, load 0.21\r\n"
	case "status":
		return "\x1b[32m●\x1b[0m " + c.label + "  active\r\n"
	default:
		return "demo: whoami, hostname, pwd,\r\nuptime, status, clear, exit\r\n"
	}
}
