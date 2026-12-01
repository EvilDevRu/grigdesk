package runner

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// solCatalog повторяет форму каталога Codex без алиасов: старшая версия семейства
// должна выбираться численно, записи без версии семейством не считаются.
func solCatalog() []StageModel {
	return []StageModel{
		{ID: "gpt-6.2-sol", Efforts: []string{"high"}, SpeedModes: []string{"standard", "fast", "ultrafast"}},
		{ID: "gpt-6.2-astra", Efforts: []string{"high"}, SpeedModes: []string{"standard", "fast", "ultrafast"}},
		{ID: "gpt-6.10-sol", Efforts: []string{"high"}, SpeedModes: []string{"standard", "fast", "ultrafast"}},
		{ID: "gpt-6-sol", Efforts: []string{"high"}, SpeedModes: []string{"standard", "fast"}},
		{ID: "gpt-5.6-sol", Efforts: []string{"high"}, SpeedModes: []string{"standard", "fast"}},
		{ID: "gpt-reserve", Efforts: []string{"high"}, SpeedModes: []string{"standard", "fast"}},
		{ID: "codex-auto-review", Efforts: []string{"high"}, SpeedModes: []string{"standard", "fast"}},
		{ID: "gpt-6.1-terra", Aliases: []string{"terra-latest"}, Efforts: []string{"high"}},
	}
}

// TestResolveCatalogModel закрывает правила приведения запроса к точному id.
func TestResolveCatalogModel(t *testing.T) {
	cases := map[string]struct {
		requested, version string
		want               string
		wantErr            error
	}{
		"empty":          {requested: "", want: ""},
		"exact id":       {requested: "gpt-6.2-sol", want: "gpt-6.2-sol"},
		"alias":          {requested: "terra-latest", want: "gpt-6.1-terra"},
		"family latest":  {requested: "sol", version: "latest", want: "gpt-6.10-sol"},
		"family no ver":  {requested: "sol", want: "gpt-6.10-sol"},
		"family version": {requested: "sol", version: "6.2", want: "gpt-6.2-sol"},
		"family dotted":  {requested: "sol", version: "6.10", want: "gpt-6.10-sol"},
		"version only":   {requested: "sol", version: "6", want: "gpt-6-sol"},
		"family miss":    {requested: "luna", wantErr: ErrModelFamilyUnavailable},
		"version miss":   {requested: "sol", version: "5", wantErr: ErrModelFamilyUnavailable},
		"version junk":   {requested: "sol", version: "six", wantErr: ErrModelFamilyUnavailable},
		"no version id":  {requested: "reserve", wantErr: ErrModelFamilyUnavailable},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			got, err := ResolveCatalogModel(solCatalog(), tc.requested, tc.version)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("ожидали %v, получили %v", tc.wantErr, err)
				}
				return
			}
			if err != nil || got != tc.want {
				t.Fatalf("ожидали %q, получили %q (%v)", tc.want, got, err)
			}
		})
	}
}

// TestCompareCatalogVersions охраняет числовое сравнение: лексикографическое ставило бы 6.9 выше 6.10.
func TestCompareCatalogVersions(t *testing.T) {
	cases := map[string]struct {
		left, right []int
		want        int
	}{
		"6.10 newer 6.9":  {left: []int{6, 10}, right: []int{6, 9}, want: 1},
		"6.2 newer 6":     {left: []int{6, 2}, right: []int{6}, want: 1},
		"6.2.1 newer 6.2": {left: []int{6, 2, 1}, right: []int{6, 2}, want: 1},
		"equal":           {left: []int{6, 2}, right: []int{6, 2, 0}, want: 0},
		"older":           {left: []int{5, 6}, right: []int{6}, want: -1},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			got := compareCatalogVersions(tc.left, tc.right)
			if (got > 0) != (tc.want > 0) || (got < 0) != (tc.want < 0) {
				t.Fatalf("ожидали знак %d, получили %d", tc.want, got)
			}
		})
	}
}

// catalogFixture готовит движок с фиктивным node: helper каталога печатает JSON моделей,
// как это делает factory-runner-models.mts, а CLI не запускается.
func catalogFixture(t *testing.T, catalog string) (DispatchRequest, string) {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "engine"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "server", "scripts"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "server", "scripts", "factoryRunnerModels.mts"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	node := filepath.Join(root, "node")
	body := "#!/bin/sh\nprintf '%s\\n' '" + catalog + "'\n"
	if err := os.WriteFile(node, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	cli := filepath.Join(root, "codex")
	if err := os.WriteFile(cli, []byte("#!/bin/sh\nexit 4\n"), 0700); err != nil {
		t.Fatal(err)
	}
	request := DispatchRequest{
		FactoryHome: filepath.Join(root, "engine"), Filesystem: "workspace-write", Worktree: root,
		Environment: []string{"NODE_BIN=" + node},
	}
	return request, cli
}

func catalogJSON(ids ...string) string {
	parts := make([]string, 0, len(ids))
	for _, id := range ids {
		parts = append(parts, `{"id":"`+id+`","efforts":["high"],"speedModes":["standard","fast","ultrafast"]}`)
	}
	return `{"schema":1,"models":[` + strings.Join(parts, ",") + `]}`
}

// TestResolveCandidateModelResolvesFamily доказывает разрешение без снимка CLI: FAMILY и VERSION
// профиля превращаются в точный id, имя семейства дальше не уходит.
func TestResolveCandidateModelResolvesFamily(t *testing.T) {
	request, cli := catalogFixture(t, catalogJSON("gpt-6.2-sol", "gpt-6.1-sol", "gpt-reserve"))
	candidate := Candidate{Provider: "codex", Binary: cli, Model: "sol", ModelVersion: "latest", Run: Run{Model: "sol"}}
	if err := resolveCandidateModel(t.Context(), request, &candidate); err != nil {
		t.Fatalf("семейство обязано разрешиться: %v", err)
	}
	if candidate.Model != "gpt-6.2-sol" || candidate.Run.Model != "gpt-6.2-sol" {
		t.Fatalf("ожидали точный id в модели запуска, получили %+v", candidate)
	}
}

// TestResolveCandidateModelKeepsUltrafastWithScope повторяет боевой путь: с подтверждённым
// снимком CLI семейство разрешается в точный id, и проверка скорости находит ultrafast
// у этого id вместо ложного «режим недоступен».
func TestResolveCandidateModelKeepsUltrafastWithScope(t *testing.T) {
	run := adapterFixture(t)
	attempt, err := run.Store.ReadAttempt(run.Identity.Task, run.Identity.Attempt)
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	write := func(name, body string, mode os.FileMode) string {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), mode); err != nil {
			t.Fatal(err)
		}
		return path
	}
	lease := write("lease", `#!/bin/sh
while [ "$1" != -- ]; do shift; done
shift
exec "$@"
`, 0700)
	codex := write("codex", `#!/bin/sh
case "$1:$2" in --version:*) echo codex-cli 0.172.0; exit 0;; esac
case "$1:$2" in features:list) printf 'fast_mode stable true\nultrafast_mode stable true\n'; exit 0;; esac
exit 4
`, 0700)
	providers := map[string]externalCLI{"codex": {
		Bin: codex, ProviderID: "codex", Identity: strings.Repeat("a", 64), ResourceKey: strings.Repeat("b", 64),
		LeaseDirectory: root, LeaseCommand: []string{lease},
	}}
	raw, err := json.Marshal(map[string]any{"schemaVersion": 1, "providers": providers})
	if err != nil {
		t.Fatal(err)
	}
	descriptor := write("external.json", string(raw), 0600)
	environment := []string{"PATH=/factory-path", "HOME=" + root, "FACTORY_EXTERNAL_CLI_DESCRIPTOR=" + descriptor}
	// Claude в фикстуре нет — его недоступность допустима, как и в бою; важен только codex.
	problems, err := SaveStageMetadataScope(attempt, run.Store, root, environment)
	if err != nil || slices.Contains(problems, "entry_unavailable:codex") {
		t.Fatalf("снимок выбранных копий: %v, %v", problems, err)
	}
	scope, problem := run.Store.ReadStageMetadataScope(attempt)
	if scope == nil || problem != "" {
		t.Fatalf("подтверждённый снимок не прочитан: %s", problem)
	}
	write("server/scripts/factoryRunnerModels.mts", "", 0600)
	node := write("node", "#!/bin/sh\ncase \"$2\" in codex) ;; *) exit 5;; esac\nprintf '%s\\n' '"+
		catalogJSON("gpt-6.2-sol", "gpt-6.1-sol")+"'\n", 0700)
	request := DispatchRequest{
		FactoryHome: filepath.Join(root, "engine"), Filesystem: "workspace-write", Worktree: root,
		MetadataScope: scope, Environment: append([]string{"NODE_BIN=" + node}, environment...),
	}
	candidate, err := prepareCandidate(request, "codex")
	if err != nil {
		t.Fatal(err)
	}
	candidate.Model, candidate.ModelVersion = "sol", "latest"
	candidate.Run.Model, candidate.Run.Speed = "sol", "ultrafast"
	if err := resolveCandidateModel(t.Context(), request, &candidate); err != nil {
		t.Fatalf("семейство обязано разрешиться: %v", err)
	}
	if candidate.Model != "gpt-6.2-sol" {
		t.Fatalf("ожидали точный id, получили %q", candidate.Model)
	}
	if err := checkCandidateSpeed(t.Context(), request, candidate); err != nil {
		t.Fatalf("ultrafast подтверждена каталогом и снимком CLI для точного id: %v", err)
	}
}

// TestResolveCandidateModelReportsMissingFamily следит, что имя семейства не уходит в CLI:
// отсутствующее семейство и недоступный каталог — разные классы ошибки префлайта.
func TestResolveCandidateModelReportsMissingFamily(t *testing.T) {
	request, cli := catalogFixture(t, catalogJSON("gpt-6.2-astra"))
	candidate := Candidate{Provider: "codex", Binary: cli, Model: "sol", ModelVersion: "latest"}
	err := resolveCandidateModel(t.Context(), request, &candidate)
	if !errors.Is(err, ErrModelFamilyUnavailable) || candidate.Model != "sol" {
		t.Fatalf("ожидали model_unavailable и нетронутую модель, получили %v, %q", err, candidate.Model)
	}
	request.FactoryHome = filepath.Join(t.TempDir(), "engine")
	err = resolveCandidateModel(t.Context(), request, &candidate)
	if !errors.Is(err, ErrStageModelsUnavailable) {
		t.Fatalf("ожидали metadata_unavailable без каталога, получили %v", err)
	}
}

// TestResolveCandidateModelSkipsExactAndOtherProviders охраняет границы шага: EXACT
// закрепляет id без каталога, исполнители с фиксированным каталогом не разрешаются.
func TestResolveCandidateModelSkipsExactAndOtherProviders(t *testing.T) {
	request := DispatchRequest{FactoryHome: filepath.Join(t.TempDir(), "engine")}
	exact := Candidate{Provider: "codex", Model: "gpt-6.0-sol", ModelExact: true}
	if err := resolveCandidateModel(t.Context(), request, &exact); err != nil || exact.Model != "gpt-6.0-sol" {
		t.Fatalf("EXACT не должен требовать каталог: %v, %q", err, exact.Model)
	}
	glm := Candidate{Provider: "glm", Model: `["zai","glm-5"]`}
	if err := resolveCandidateModel(t.Context(), request, &glm); err != nil || glm.Model != `["zai","glm-5"]` {
		t.Fatalf("glm разрешается собственным каталогом: %v, %q", err, glm.Model)
	}
	empty := Candidate{Provider: "codex"}
	if err := resolveCandidateModel(t.Context(), request, &empty); err != nil {
		t.Fatalf("пустая модель — политика провайдера по умолчанию: %v", err)
	}
}

// TestParseCatalogModelID держит форму id, которая считается семейством.
func TestParseCatalogModelID(t *testing.T) {
	for id, want := range map[string]string{
		"gpt-6.2-sol": "sol", "gpt-6-sol": "sol", "gpt-6.1-terra": "terra", "gpt-6.2": "",
	} {
		ref, ok := parseCatalogModelID(id)
		if !ok || ref.family != want {
			t.Fatalf("%s: ожидали семейство %q, получили %+v (%v)", id, want, ref, ok)
		}
	}
	for _, id := range []string{"gpt-reserve", "codex-auto-review", "sol", ""} {
		if _, ok := parseCatalogModelID(id); ok {
			t.Fatalf("%s: запись без версии не является семейством", id)
		}
	}
	if got, ok := parseCatalogVersion("6.2x"); ok || got != nil {
		t.Fatalf("мусорная версия не разбирается: %v (%v)", got, ok)
	}
}
