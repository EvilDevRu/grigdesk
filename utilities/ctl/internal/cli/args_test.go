package cli

import "testing"

func TestParseServerStartJSON(t *testing.T) {
	args, err := parse([]string{"server", "start", "--wait", "--json"})
	if err != nil {
		t.Fatal(err)
	}
	if args.kind != "server" || args.action.Name != "start" || !args.action.Wait || !args.json {
		t.Fatalf("server start arguments = %+v", args)
	}
}
