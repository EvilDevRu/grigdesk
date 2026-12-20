# Guard данных и внешние команды payload

Ранний startDataHome проверяет размещение D относительно runtimeInstallationRoot(),
а owner server.lock продолжает хранить фактический ресурсный R. Это допускает
R внутри D/runtimes/server/packages, сохраняя прежний запрет D внутри I и source-кода внутри D.
Общий checkPlacement не ослаблен. DataHomeCheck без --code-root использует I;
явный аргумент сохраняет прежнее source-поведение.

Config публикует `installationBin` для команд комплекта. DeepSeek, GLM и Qwen используют
путь ELF, сохранённый после npm-установки, либо явный внешний путь. `GrigDeskCliPath`
принимает `binDirectory`; app и Factory передают `installationBin`. Module URLs и ресурсы
продолжают использовать R.
