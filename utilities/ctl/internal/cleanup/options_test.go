package cleanup

import (
	"strings"
	"testing"
)

// TestFolderOptions отделяет управление папками от чтения размеров.
// Ошибку фильтра нельзя превращать в согласие на более широкую операцию.
func TestFolderOptions(t *testing.T) {
	code := strings.Repeat("a", 64)
	for _, args := range [][]string{
		{"--apply"}, {"--apply", "yes"}, {"--apply", code, "--dry-run"}, {"--apply", code, "--inventory"},
		{"--interrupted"}, {"--inventory", "--interrupted"}, {"--chat-runs", "--interrupted", "--cache"},
		{"--interrupted", "--chat-runs", "--temporary"}, {"--chat-runs", "--pin", "--interrupted"},
		{"--chat-runs", "--interrupted", "--older-than", "59m"},
		{"--chat-runs", "--run", "cache-" + strings.Repeat("b", 64), "--interrupted"},
		{"--project", "demo"}, {"--temporary"}, {"--chat-runs", "--keep-generations", "2"},
		{"--chat-runs", "--inventory"}, {"--inventory", "--topic", "../a"},
		{"--chat-runs", "--project", "demo", "--no-project"}, {"--chat-runs", "--project", "--json"},
		{"--chat-runs", "--run", "../victim"}, {"--chat-runs", "--run", "run-a", "--run", "run-a"},
		{"--chat-runs", "--cache", "--temporary"}, {"--chat-runs", "--pin", "--unpin"},
		{"--chat-runs", "--artifact", "build"}, {"--artifact", "../other"}, {"--artifact", "chat-runs"},
		{"--run", "run-1"}, {"--older-than", "-1h"}, {"--keep-generations", "0"},
		{"--older-than", "9007199254740991d"}, {"--json", "--json"}, {"--unknown"},
	} {
		if _, err := parse(args); err == nil {
			t.Fatalf("опасное сочетание принято %q", args)
		}
	}
	for _, args := range [][]string{
		{}, {"--json"}, {"--inventory", "--topic", "chat-runs"},
		{"--chat-runs", "--temporary", "--project", "demo", "--dry-run"},
		{"--chat-runs", "--cache", "--no-project"},
		{"--chat-runs", "--interrupted", "--project", "demo", "--dry-run"},
		{"--interrupted", "--chat-runs", "--no-project", "--older-than", "60m", "--apply", code},
		{"--chat-runs", "--pin", "--run", "run-12345678-1234-1234-1234-123456789abc"},
		{"--artifact", "one", "--artifact", "two", "--apply", code}, {"--chat-runs", "--unpin"},
	} {
		if _, err := parse(args); err != nil {
			t.Fatalf("аргументы %q отклонены: %v", args, err)
		}
	}
}
