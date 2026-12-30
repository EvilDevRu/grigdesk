package db

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

// Одна выборка может содержать пропуски и разный порядок ключей.
// Проверяем и точное целое вне диапазона JavaScript, и строковые значения.
func TestGridKeepsTypesAndOrder(t *testing.T) {
	var g grid
	err := json.Unmarshal([]byte(`{
        "rows":[
            {"id":9007199254740993,"slot":null,"__proto__":"<img src=x>"},
            {"slot":"null","id":0,"nested":{"a":1}},
            {"nested":[1,true]}
        ],
        "truncated":true,"totalRows":null
    }`), &g)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(g.Fields, []string{"id", "slot", "__proto__", "nested"}) || !g.Truncated || g.Total != nil {
		t.Fatal(g.Fields)
	}

	a, b, c := g.Rows[0], g.Rows[1], g.Rows[2]
	if *a[0] != "9007199254740993" || a[1] != nil || *a[2] != "<img src=x>" ||
		*b[0] != "0" || *b[1] != "null" || b[2] != nil || *b[3] != `{"a":1}` ||
		c[0] != nil || *c[3] != "[1,true]" {
		t.Fatal("Положение или значение полей не сохранилось")
	}

	oversized := `{"rows":[` + strings.Repeat("0,", 10000) + `1]}`
	if json.Unmarshal([]byte(oversized), &g) == nil {
		t.Fatal("Не применилось ограничение результата")
	}
}

// Имена объектов выдаёт недоверенный сервер БД. Генератору разрешены только
// одиночные запросы зарегистрированного способа просмотра.
func TestBrowse(t *testing.T) {
	tables := sampleGrid(`{"rows":[{"Tables_in_shop":"orders"},{"Tables_in_shop":"заказы"}]}`)
	if !slices.Equal(tables.objects("tables"), []string{"orders", "заказы"}) ||
		tables.objects("unknown") != nil {
		t.Fatal(tables)
	}
	keys := sampleGrid(`{"rows":["0",["shop:12","shop:13"]]}`)
	if !slices.Equal(keys.objects("keys"), []string{"shop:12", "shop:13"}) {
		t.Fatal(keys)
	}
	browseText := func(kind, mode, name string) string {
		return pageText(Query{
			Browse: kind,
			Mode:   mode,
			Text:   name,
		})
	}
	quote := string(rune(96))
	if browseText("tables", "data", "order") != "SELECT * FROM "+quote+"order"+quote+" LIMIT 100" ||
		browseText("tables", "structure", "order") != "DESCRIBE "+quote+"order"+quote ||
		browseText("keys", "structure", "shop:12") != "TYPE shop:12" ||
		browseText("keys", "data", "shop:12") != "GET shop:12" {
		t.Fatal("Неожиданный формат команды")
	}

	for _, name := range []string{"", "t;select", "x" + quote + "--", "x\r\nGET", "key value", "-x"} {
		if browseText("tables", "data", name) != "" || browseText("keys", "data", name) != "" {
			t.Fatal(name)
		}
	}
}

// Неверный запрос не обращается к транспорту даже при наличии порта.
// В частности, SSH-подключению нельзя приписать другой туннель или новый путь.
func TestRejectInvalidCommands(t *testing.T) {
	for _, q := range []Query{
		{
			Kind: "open",
			ID:   "../sessions",
		},
		{
			Kind:   "openSSH",
			ID:     "tunnel",
			Tunnel: "another",
		},
		{
			Kind:   "open",
			ID:     "db",
			Tunnel: "bad\nheader",
		},
		{
			Kind:     "ssh",
			Password: "private",
		},
		{
			Kind:  "answer",
			ID:    "request",
			Phase: "grant",
		},
		{
			Kind:       "grant",
			ID:         "db",
			ChatKey:    "x",
			Duration:   "turn",
			Generation: 1,
		},
		{
			Kind:       "grant",
			ID:         "db",
			ChatKey:    "x",
			Duration:   "project",
			Generation: 1,
		},
		{
			Kind:     "grant",
			ID:       "db",
			ChatKey:  "x",
			Duration: "15m",
		},
		{
			Kind: "poll",
			ID:   "query",
		},
		{
			Kind:   "browse",
			ID:     "db",
			Browse: "external",
			Mode:   "data",
			Text:   "users",
		},
		{
			Kind:        "apply",
			ID:          "../job",
			ReviewToken: "missing",
		},
		{
			Kind: "query",
			ID:   "db",
			Text: " ",
		},
		{
			Kind: "connect",
			ID:   "db",
		},
	} {
		if reply := Handle(t.Context(), 0, q); reply.Error != "invalid" {
			t.Fatal(q.Kind, reply.Error)
		}
	}
}

// Каталог человека содержит тип объекта. Фильтр и номер страницы
// применяются к установленному имени, а локальный поиск в SQL не входит.
func TestObjectPages(t *testing.T) {
	g := sampleGrid(`{"rows":[
		{"db":"shop","kind":"BASE TABLE","name":"orders"},
		{"db":"shop","kind":"VIEW","name":"summary"}
	]}`).catalog()
	if g.Database != "shop" || !slices.Equal(g.Views, []string{"summary"}) || len(g.Objects) != 2 {
		t.Fatal(g)
	}

	q := Query{
		Kind:   "prepareBrowse",
		Text:   g.Objects[0],
		Browse: "tables",
		Mode:   "data",
		Limit:  25,
		Offset: 50,
		Where:  " status = 'paid' ",
	}
	cmd := "SELECT * FROM `orders` WHERE (status = 'paid') LIMIT 25 OFFSET 50"
	if r := Handle(t.Context(), 0, q); r.PreviewText != cmd || r.ID != "" {
		t.Fatal(r)
	}
	q.Where = "x; SELECT 1"
	if pageText(q) != "" {
		t.Fatal("Вторая команда в фильтре")
	}
	q.Where = ""
	q.Offset = -1
	if pageText(q) != "" {
		t.Fatal("Отрицательное смещение")
	}
}
