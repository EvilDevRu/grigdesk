package state

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPendingLegacyProfileChannel(t *testing.T) {
	control := filepath.Join(t.TempDir(), "control")
	store := Store{ControlDir: control}
	attempt := Attempt{Task: "42", ID: "a_" + strings.Repeat("a", 32)}
	channel := "c_" + strings.Repeat("b", 32)
	parent := filepath.Join(control, "profile-channels", "t42")
	generation := filepath.Join(parent, channel)
	if err := os.MkdirAll(generation, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(dir, name string, value string) string {
		t.Helper()
		raw := []byte(value)
		if err := os.WriteFile(filepath.Join(dir, name), raw, 0600); err != nil {
			t.Fatal(err)
		}
		return digestOf(raw)
	}
	check := func(expected bool) {
		t.Helper()
		if pending, err := store.PendingLegacyProfileChannel(attempt); err != nil || pending != expected {
			t.Fatalf("pending = %v, ожидалось %v: %v", pending, expected, err)
		}
	}
	check(false)
	digest := write(generation, "intent.json", `{"format":1,"task":"42","attempt":"`+attempt.ID+
		`","channel":"`+channel+`","visit":"b_`+strings.Repeat("c", 32)+`"}`)
	check(true)
	common := `{"format":1,"channel":"` + channel + `","intentSHA256":"` + digest + `"`
	write(parent, "active.json", common+`,"task":"42","attempt":"`+attempt.ID+`"}`)
	closed := write(generation, "closed.json", common+`,"phase":"closed","closeRC":0}`)
	write(generation, "closed-confirmed.json", common+`,"closedSHA256":"`+closed+`"}`)
	check(true)
	if err := os.Remove(filepath.Join(parent, "active.json")); err != nil {
		t.Fatal(err)
	}
	check(false)
	write(generation, "closed-confirmed.json", common+`,"closedSHA256":"`+strings.Repeat("d", 64)+`"}`)
	if _, err := store.PendingLegacyProfileChannel(attempt); err == nil {
		t.Fatal("подменённая квитанция закрытия принята")
	}
}
