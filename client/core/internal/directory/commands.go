package directory

import (
	"encoding/json"
	"regexp"
	"strings"
)

// Данные для выбора в редакторе. Путь к навыку, параметры RPC и другие
// служебные поля исполнителя в клиент не передаются.
type Command struct {
	Cmd         string `json:"cmd"`
	Desc        string `json:"desc"`
	Run         string `json:"run"`
	Kind        string `json:"kind,omitempty"`
	Args        bool   `json:"args,omitempty"`
	UserMessage bool   `json:"userMessage,omitempty"`
	Hint        string `json:"hint,omitempty"`
}

type CommandList []Command

type CommandCatalog struct {
	Commands CommandList `json:"commands"`
	Skills   CommandList `json:"skills"`
}

var commandName = regexp.MustCompile(`^[/$][\pL\pN_.:-]{1,128}$`)

// Нераспознанная подсказка не должна мешать открытию истории и выбору модели.
// Пустой список навыков сессии отличается от отсутствия поддержки у старого сервера.
func (list *CommandList) UnmarshalJSON(data []byte) error {
	var entries []json.RawMessage
	*list = nil
	if json.Unmarshal(data, &entries) != nil || entries == nil {
		return nil
	}

	result := make(CommandList, 0, len(entries))
	for _, entry := range entries {
		var item Command
		if json.Unmarshal(entry, &item) != nil || !commandName.MatchString(item.Cmd) ||
			(item.Run != "prompt" && item.Run != "none") || (item.Kind != "" && item.Kind != "skill") {
			continue
		}
		result = append(result, item)
	}
	*list = result
	return nil
}

// Служебный запрос обязан начинаться той же командой, что выбрана в меню.
// Доступность проверит сервер по собственному каталогу выбранного исполнителя.
func ValidSlashCommand(cmd, message string) bool {
	text := strings.TrimSpace(message)
	return strings.HasPrefix(cmd, "/") && commandName.MatchString(cmd) &&
		(text == cmd || strings.HasPrefix(text, cmd+" "))
}

// Директива остаётся частью сообщения. Между именем и запросом могут
// быть переносы строк, которые редактор сохраняет вместе с текстом.
func ValidUserCommand(cmd, message string) bool {
	if !strings.HasPrefix(cmd, "/") || !commandName.MatchString(cmd) {
		return false
	}
	for word := range strings.FieldsSeq(message) {
		return word == cmd
	}
	return false
}
