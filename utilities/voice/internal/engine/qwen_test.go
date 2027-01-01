package engine

import (
	"slices"
	"strings"
	"testing"
)

// Пробный русский относится только к базовым голосам Plus. Для чтения
// каталога и проверки языка ключ не нужен, доступность остаётся отдельной.
func TestTokenTrialLanguages(t *testing.T) {
	qwen := Qwen{Service: tokenService}
	voices, err := qwen.Voices(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(voices) != 600 || voices[0].ID != qwen.Meta().Default {
		t.Fatal("Изменился каталог или первый голос Token Plan")
	}

	samples := map[string]int{}
	for _, v := range voices {
		if v.Available {
			t.Errorf("Голос %s доступен без подписочного ключа", v.ID)
		}
		switch v.ID {
		case "longanhuan_v3.6":
			if !slices.Contains(v.Languages, "ru") || len(v.TrialLanguages) != 0 {
				t.Error("Русский у Long An Huan не должен быть пробным")
			}
		case "longanlingxin", "longanlufeng":
			if v.CanSpeak("ru") || !v.CanSpeak("en") || !v.CanSpeak("zh") {
				t.Errorf("Изменились языки системного голоса %s", v.ID)
			}
		default:
			if !strings.HasPrefix(v.ID, "qwen-audio-3.0-tts-plus-") || len(v.Languages) != 1 ||
				!v.CanSpeak("ru") || !slices.Equal(v.TrialLanguages, []string{"ru"}) {
				t.Fatalf("Неверные языки базового голоса %+v", v)
			}
			samples[v.Languages[0]]++
		}
	}
	if samples["zh"] != 589 || samples["en"] != 8 {
		t.Errorf("Изменились языки образцов Plus: %v", samples)
	}
}

// У обычного API собственный каталог. Добавление пробного языка подписке
// не должно менять статус русского у дикторов Model Studio.
func TestStudioLanguages(t *testing.T) {
	voices, err := (Qwen{Service: "model-studio"}).Voices(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(voices) != 48 {
		t.Fatalf("Голосов Model Studio: %d", len(voices))
	}
	for _, v := range voices {
		if !slices.Contains(v.Languages, "ru") || len(v.TrialLanguages) != 0 {
			t.Errorf("Изменились языки Model Studio у %s", v.ID)
		}
	}
}
