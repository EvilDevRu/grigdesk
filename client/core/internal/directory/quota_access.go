package directory

const QwenCloudOrigin = "https://account.qwencloud.com"

// Описание способа входа из /api/providers остаётся внутри Go. В окно
// передаём только название кабинета, без переменных, масок и адресов.
type QuotaAccess struct {
	BrowserCredentials *struct{ Name, Origin string }
	Credentials        []struct {
		Env   string
		Set   bool
		Value any
	}
}

// Повторный вход сохраняет действующий ключ модели. Для Team, другого
// сервиса или ручного каталога такой вход мог бы переключить подключение.
func (a QuotaAccess) QuotaLogin(id string) string {
	login := a.BrowserCredentials
	if id != "qwen" || login == nil || login.Origin != QwenCloudOrigin || login.Name != "QwenCloud" {
		return ""
	}

	var plan, key bool
	for _, field := range a.Credentials {
		switch field.Env {
		case "GRIGDESK_QWEN_SERVICE":
			plan = field.Value == "qwencloud-token"
		case "GRIGDESK_QWENCLOUD_PLAN_EDITION":
			if field.Value == "team" {
				return ""
			}
		case "DASHSCOPE_API_KEY":
			key = field.Set
		}
	}

	if plan && key {
		return login.Name
	}
	return ""
}
