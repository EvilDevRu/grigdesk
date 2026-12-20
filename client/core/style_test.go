package main

import (
	"io/fs"
	"os"
	"path"
	"regexp"
	"strings"
	"testing"
)

var styleRules = []struct {
	pattern *regexp.Regexp
	source  string
}{
	{regexp.MustCompile(`(?i)["']#[a-f0-9]{3,8}["']`), "Skin.colors"},
	{regexp.MustCompile(`\b(?:radius|cornerRadius)\s*:\s*[1-9]`), "Skin.radius"},
	{regexp.MustCompile(`\bfont\.(?:pixelSize|pointSize|letterSpacing)\s*:\s*[0-9]`), "Skin.text"},
	{regexp.MustCompile(`\blineHeight\s*:\s*[0-9]`), "Skin.text"},
	{regexp.MustCompile(`\bfont\.(?:weight|family)\s*:\s*(?:Font\.|["']|[0-9])`), "Skin.text"},
	{regexp.MustCompile(`\b(?:[a-zA-Z]*[Ss]pacing|\w*[Mm]argins?|\w*[Pp]adding)\s*:\s*-?[1-9]`), "Skin.space"},
	{regexp.MustCompile(`\b(?:iconSize|border\.width)\s*:\s*[1-9]`), "Skin.sizes"},
	{regexp.MustCompile(`\b(?:ToolTip\.delay|duration)\s*:\s*[1-9]`), "Skin.motion"},
	{regexp.MustCompile(`\b\w*(?:[wW]idth|[hH]eight)\s*[<>]=?\s*[1-9]\d{2,}`), "Skin.limits"},
	{
		regexp.MustCompile(`\bimplicit(?:Width|Height)\s*:\s*[1-9]\d{2,}(?:\.\d+)?\s*(?:$|//|[;}])`),
		"Skin.sizes",
	},
	{regexp.MustCompile(`\bsequences?\s*:\s*\[?["']`), "Commands"},
	{regexp.MustCompile(`\bbackground\s*:\s*Rectangle\s*\{`), "ActionSurface / FieldSurface / PopupSurface"},
}

var primitive = regexp.MustCompile(
	`\b(Button|ToolButton|Label|Text|Switch|CheckBox|ComboBox|TextField|ProgressBar)\s*\{`,
)

var wrappers = map[string]string{
	"Button":      "DeskButton",
	"ToolButton":  "DeskButton",
	"Label":       "Caption",
	"Text":        "Caption",
	"Switch":      "DeskToggle",
	"CheckBox":    "DeskToggle",
	"ComboBox":    "Choice",
	"TextField":   "Search",
	"ProgressBar": "ProgressTrack",
}

// Проверяем только явные литералы в привязках и дубли базовых контролов.
// Формулы геометрии, нулевые отступы и круглые метки зависят от места применения.
func styleViolation(name, line string) string {
	line = strings.TrimSpace(line)
	if strings.HasPrefix(line, "//") || strings.HasPrefix(line, "*") {
		return ""
	}
	for _, rule := range styleRules {
		if rule.pattern.MatchString(line) {
			return rule.source
		}
	}
	if match := primitive.FindStringSubmatch(line); match != nil {
		component := wrappers[match[1]]
		if name != "components/"+component+".qml" {
			return component
		}
	}
	return ""
}

// Сканируем исходники, включая редко открываемые диалоги и мобильные компоненты.
// Тема определяет значения сама. Тестовые примеры лежат вне каталога поставки.
func TestViewStyles(t *testing.T) {
	ui := os.DirFS("../ui")
	err := fs.WalkDir(ui, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || path.Ext(name) != ".qml" || strings.HasPrefix(name, "theme/") {
			return err
		}
		data, err := fs.ReadFile(ui, name)
		if err != nil {
			return err
		}

		for i, line := range strings.Split(string(data), "\n") {
			if source := styleViolation(name, line); source != "" {
				t.Errorf("ui/%s:%d: используйте %s — %s", name, i+1, source, strings.TrimSpace(line))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// Проверяем как запрещённые примеры, так и похожие допустимые выражения.
// Это не даёт случайно запретить локальную геометрию или сам базовый компонент.
func TestStyleRules(t *testing.T) {
	cases := map[string]string{
		`color: "#ffaabb"`:                   "Skin.colors",
		`border.color: enabled ? '#abc' : x`: "Skin.colors",
		"radius: 12":                         "Skin.radius",
		"font.pixelSize: 13":                 "Skin.text",
		"font.weight: Font.Bold":             "Skin.text",
		"Layout.leftMargin: -8":              "Skin.space",
		"rowSpacing: 4":                      "Skin.space",
		"iconSize: 18":                       "Skin.sizes",
		"ToolTip.delay: 400":                 "Skin.motion",
		"narrow: root.width <= 540":          "Skin.limits",
		`sequence: "Ctrl+N"`:                 "Commands",
		"delegate: Button {":                 "DeskButton",
		"control: TextField {":               "Search",
		"background: Rectangle {":            "ActionSurface / FieldSurface / PopupSurface",
		"radius: width / 2":                  "",
		"radius: btn.cornerRadius":           "",
		"spacing: 0":                         "",
		"spacing: Skin.space.md":             "",
		"DeskButton {":                       "",
		"// Button {":                        "",
		`placeholderText: "#RRGGBB"`:         "",

		"implicitWidth: 188":                    "Skin.sizes",
		"implicitHeight: 100.5 // Размер":       "Skin.sizes",
		"Item { implicitHeight: 100 }":          "Skin.sizes",
		"implicitHeight: 99":                    "",
		"implicitHeight: 0":                     "",
		"implicitWidth: 188 + padding":          "",
		"implicitHeight: Math.min(height, 260)": "",
		"implicitWidth: Skin.sizes.choiceWidth": "",
	}
	for line, want := range cases {
		if got := styleViolation("Page.qml", line); got != want {
			t.Errorf("%s: получено %q, ожидалось %q", line, got, want)
		}
	}
	if got := styleViolation("components/DeskButton.qml", "Button {"); got != "" {
		t.Errorf("Базовый компонент должен иметь доступ к Button, получено %q", got)
	}
}
