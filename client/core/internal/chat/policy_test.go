package chat

import (
	"encoding/json"
	"reflect"
	"testing"
)

// Одинаковые время и имя не склеивают разные причины. Повтор события из
// снимка не удваивает заметку, а произвольный серверный текст не публикуется.
func TestCommandPolicyNotes(t *testing.T) {
	var message Message
	err := json.Unmarshal([]byte(`{"role":"assistant","steps":[
		{"k":"note","at":1,"label":"commandPolicy","reasonCode":"ssh","text":"hidden"},
		{"k":"note","at":1,"label":"commandPolicy","reasonCode":"db"},
		{"k":"note","at":2,"label":"commandPolicy","reasonCode":"unparsed"},
		{"k":"note","at":3,"label":"commandPolicy","reasonCode":"unrequested"},
		{"k":"note","at":4,"label":"commandPolicy","reasonCode":"other"},
		{"k":"note","at":5,"label":"other","reasonCode":"ssh"}
	]}`), &message)
	if err != nil {
		t.Fatal(err)
	}

	var live Window
	for _, step := range message.Steps {
		live.Add(step)
		live.Add(step)
	}
	saved := message.Public().Actions
	turn := live.Snapshot("run", 0)
	if len(saved) != 4 || turn.Current != nil || !reflect.DeepEqual(saved, turn.Actions) {
		t.Fatalf("история %+v, живой ход %+v", saved, turn)
	}
	for i, code := range []string{"ssh", "db", "unparsed", "unrequested"} {
		want := Action{CommandPolicy: code, At: message.Steps[i].At}
		if !reflect.DeepEqual(saved[i], want) {
			t.Fatalf("причина %s, строка %+v", code, saved[i])
		}
	}
}
