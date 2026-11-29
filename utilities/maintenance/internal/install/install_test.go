package install

import "testing"

func TestDarwinPathsKeepProgramAndDataSeparate(t *testing.T) {
	const home = "/Users/Example"
	for _, item := range []struct {
		name, root, data string
		valid            bool
	}{
		{"separate", home + "/Library/Application Support/GrigDesk", home + "/.grigdesk", true},
		{"different sibling", home + "/Program", home + "/program-data", true},
		{"space in data", home + "/Program", home + "/data space", false},
		{"home as data", home + "/Program", "/users/example", false},
		{"identical", home + "/Program", home + "/program", false},
		{"data below program", home + "/Program", home + "/program/data", false},
		{"program below data", home + "/Program/nested", home + "/program", false},
	} {
		t.Run(item.name, func(t *testing.T) {
			err := validateDarwinPaths(Options{Root: item.root, DataHome: item.data}, home)
			if (err == nil) != item.valid {
				t.Fatalf("validate paths: valid = %v, got %v", item.valid, err)
			}
		})
	}
}
