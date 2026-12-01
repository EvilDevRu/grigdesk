package runner

// runGlmAdapter передаёт выбранный режим доступа и точный descriptor запуска.
// Неизвестные ошибки провайдера не подтверждают возможность повторного вызова.
func runGlmAdapter(
	run Run, node, access string, policy routePolicy, prompt string,
) (Outcome, *AdapterError) {
	if access != "api" && access != "coding-plan" {
		return Outcome{RC: 4}, adapterError(4, "GLM требует api или coding-plan")
	}
	if err := checkWrapperPolicy(policy, ""); err != nil {
		return Outcome{RC: err.Code}, err
	}
	if changed := run.versionError("glm"); changed != nil {
		return Outcome{RC: changed.Code}, changed
	}
	if run.Model == "" {
		return Outcome{RC: 4}, adapterError(4, "GLM требует модель из каталога")
	}
	result, err := runACPWrapper(run, node, "glm", policy.filesystem, prompt,
		[]string{"GRIGDESK_GLM_API_MODE=" + access})
	if err != nil {
		return Outcome{RC: err.Code}, err
	}
	return run.terminal(result, processClass(result.RC))
}
