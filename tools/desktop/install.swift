import AppKit
import Foundation

let fm = FileManager.default
let russian = Locale.preferredLanguages.first?.hasPrefix("ru") ?? false

enum Mode: String, CaseIterable {
    case local, remote, server
}

enum InstallError: Error {
    case invalidArguments
    case foreignFolder
    case damagedPackage
}

// Тот же выбор поддерживает запуск из Finder и автоматическую проверку
// в новой папке сборщика. По умолчанию устанавливается локальная пара.
func selection() throws -> (Mode, URL)? {
    let args = CommandLine.arguments
    if args.count == 4 && args[1] == "--verify-install", let mode = Mode(rawValue: args[2]) {
        let path = URL(fileURLWithPath: args[3], isDirectory: true)
        guard !fm.fileExists(atPath: path.path) else { throw InstallError.foreignFolder }
        return (mode, path)
    }
    guard args.count == 1 else { throw InstallError.invalidArguments }
    NSApplication.shared.setActivationPolicy(.regular)
    NSApp.activate(ignoringOtherApps: true)
    let dialog = NSAlert()
    dialog.messageText = russian ? "Установка GrigDesk" : "Install GrigDesk"
    dialog.informativeText = russian
        ? "Выберите компоненты. Папка установки — ~/Applications/GrigDesk."
        : "Choose components to install in ~/Applications/GrigDesk."
    let options = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 300, height: 28))
    options.addItems(withTitles: russian
        ? ["Local — клиент и сервер", "Remote — только клиент", "Server — только сервер"]
        : ["Local — client and server", "Remote — client only", "Server — server only"])
    dialog.accessoryView = options
    dialog.addButton(withTitle: russian ? "Установить" : "Install")
    dialog.addButton(withTitle: russian ? "Отмена" : "Cancel")
    guard dialog.runModal() == .alertFirstButtonReturn else { return nil }
    return (Mode.allCases[options.indexOfSelectedItem],
            fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications/GrigDesk"))
}

// После распаковки переносим оба компонента одной операцией. Не заменяем каталог,
// который не был создан этим установщиком. Настройки и проекты лежат вне него.
func install(_ mode: Mode, at target: URL) throws {
    let parent = target.deletingLastPathComponent()
    try fm.createDirectory(at: parent, withIntermediateDirectories: true)
    let staging = parent.appendingPathComponent(".grigdesk-\(UUID().uuidString)")
    try fm.createDirectory(at: staging, withIntermediateDirectories: false,
                           attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: staging) }
    guard let source = Bundle.main.resourceURL else { throw InstallError.damagedPackage }
    for role in ["client", "server"] {
        if (role == "client" && mode == .server) || (role == "server" && mode == .remote) {
            continue
        }
        let ditto = Process()
        ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        ditto.arguments = ["-x", "-k", source.appendingPathComponent(role + ".zip").path, staging.path]
        try ditto.run()
        ditto.waitUntilExit()
        guard ditto.terminationStatus == 0 else { throw InstallError.damagedPackage }
    }
    try fm.copyItem(at: source.appendingPathComponent("LICENSE"),
                    to: staging.appendingPathComponent("LICENSE"))
    let marker = ".grigdesk-install"
    try Data(mode.rawValue.utf8).write(to: staging.appendingPathComponent(marker))
    if fm.fileExists(atPath: target.path) {
        let info = try target.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey])
        let previous = try String(contentsOf: target.appendingPathComponent(marker), encoding: .utf8)
        guard info.isSymbolicLink != true, info.isDirectory == true, Mode(rawValue: previous) != nil
            else { throw InstallError.foreignFolder }
        _ = try fm.replaceItemAt(target, withItemAt: staging, options: [.usingNewMetadataOnly])
    } else {
        try fm.moveItem(at: staging, to: target)
    }
}

do {
    if let (mode, path) = try selection() {
        try install(mode, at: path)
        if CommandLine.arguments.count == 1 {
            NSWorkspace.shared.open(path)
        }
    }
} catch {
    if CommandLine.arguments.count == 1 {
        NSAlert(error: error).runModal()
    } else {
        FileHandle.standardError.write(Data("\(error)\n".utf8))
    }
    exit(1)
}
