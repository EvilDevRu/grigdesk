import AppKit
import Foundation

@main
@MainActor
struct Installer {
    let fm = FileManager.default
    let strings: [String: String]
    let version: String
    let resources: URL

    // Для мастера нужен тот же набор переводов, что и при упаковке в Windows.
    // Язык выбираем до первого диалога, включая сообщения об ошибках.
    init() throws {
        guard let source = Bundle.main.resourceURL,
              let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String else {
            throw InstallError.damagedPackage
        }
        let data = try Data(contentsOf: source.appendingPathComponent("installer.json"))
        let messages = try JSONDecoder().decode([String: [String: String]].self, from: data)
        let language = Locale.preferredLanguages.first?.hasPrefix("ru") == true ? "ru" : "en"
        guard let strings = messages[language] else {
            throw InstallError.damagedPackage
        }
        self.resources = source
        self.version = version
        self.strings = strings
    }

    func text(_ key: String) -> String {
        strings[key] ?? key
    }

    // Выбор действия и выбор режима разделены. Обновление или восстановление
    // не меняет состав компонентов даже при повторной установке отдельного сервера.
    func choose<T: RawRepresentable>(_ items: [T], title: String, details: String,
                                     button: String) -> T? where T.RawValue == String {
        let dialog = NSAlert()
        dialog.messageText = title
        dialog.informativeText = details
        let options = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 400, height: 28))
        options.addItems(withTitles: items.map { text($0.rawValue) })
        dialog.accessoryView = options
        dialog.addButton(withTitle: text(button))
        dialog.addButton(withTitle: text("cancel"))
        guard dialog.runModal() == .alertFirstButtonReturn else {
            return nil
        }
        return items[options.indexOfSelectedItem]
    }

    // lsof проверяет конкретные файлы этой установки. Не закрываем процессы
    // по общему имени Node и не полагаемся на наличие окна в Dock.
    func ensureIdle(at target: URL) throws {
        let entries = ["GrigDesk.app/Contents/MacOS/GrigDesk", "backend/runtime/node/bin/node"]
        let files = entries.map { target.appendingPathComponent($0).path }
            .filter { fm.fileExists(atPath: $0) }
        if files.isEmpty {
            return
        }
        let check = Process()
        let pipe = Pipe()
        check.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        check.arguments = ["-nP", "-t"] + files
        check.standardOutput = pipe
        check.standardError = pipe
        try check.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        check.waitUntilExit()
        guard check.terminationStatus == 1, data.isEmpty else {
            throw InstallError.busy
        }
    }

    // Перенос или удаление папки с подключённым томом затронуло бы внешние
    // данные. Вложенные точки монтирования сначала должен отключить владелец.
    func checkVolumes(_ roots: [URL]) throws {
        guard let volumes = fm.mountedVolumeURLs(includingResourceValuesForKeys: nil, options: []) else {
            throw InstallError.unsafeProfile
        }
        for volume in volumes {
            if roots.contains(where: { volume.path == $0.path || volume.path.hasPrefix($0.path + "/") }) {
                throw InstallError.unsafeProfile
            }
        }
    }

    // Распаковываем во временный каталог у самой цели. После распаковки
    // повторно сверяем прежнюю установку и только потом меняем её целиком.
    func install(_ mode: Mode, at target: URL, previous: Installation?) throws {
        let parent = target.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        guard parent.resolvingSymlinksInPath().path == parent.path else {
            throw InstallError.foreignFolder
        }
        let staging = parent.appendingPathComponent(".grigdesk-\(UUID().uuidString)")
        try fm.createDirectory(at: staging, withIntermediateDirectories: false,
                               attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: staging) }
        for role in ["client", "server"] {
            if (role == "client" && mode == .server) || (role == "server" && mode == .remote) {
                continue
            }
            let ditto = Process()
            ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
            ditto.arguments = ["-x", "-k", resources.appendingPathComponent(role + ".zip").path, staging.path]
            try ditto.run()
            ditto.waitUntilExit()
            guard ditto.terminationStatus == 0 else {
                throw InstallError.damagedPackage
            }
        }
        try fm.copyItem(at: resources.appendingPathComponent("LICENSE"),
                        to: staging.appendingPathComponent("LICENSE"))
        try Data(mode.rawValue.utf8).write(to: staging.appendingPathComponent(Installation.marker))
        try Data(version.utf8).write(to: staging.appendingPathComponent(Installation.versionFile))
        try Installation.verifyPackage(at: staging, mode: mode, version: version)
        guard try Installation.read(at: target) == previous else {
            throw InstallError.foreignFolder
        }
        if previous != nil {
            try checkVolumes([target])
            try ensureIdle(at: target)
            _ = try fm.replaceItemAt(target, withItemAt: staging, options: [.usingNewMetadataOnly])
        } else {
            try fm.moveItem(at: staging, to: target)
        }
    }

    // Обычное удаление не читает данные. Для полной очистки указываем
    // фактические цели, запрашиваем DELETE и оставляем отмену кнопкой по умолчанию.
    func remove(_ existing: Installation, purge: Bool) throws {
        let home = fm.homeDirectoryForCurrentUser
        let plan = try Removal(installed: existing, home: home, purge: purge)
        let dialog = NSAlert()
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 400, height: 26))
        let paths = [existing.folder] + plan.profiles
        dialog.alertStyle = .warning
        dialog.messageText = text(purge ? "purge" : "removeConfirm")
        var details = [text("closeFirst"), existing.folder.url.path]
        if purge {
            details += [text("nativePurge"), text("profileShared")]
            details += plan.profiles.map { $0.url.path }
            if existing.mode != .server {
                details.append(text("profileSettings") + " · " + Removal.settings)
            }
            details.append(text("purgeConfirm"))
            dialog.accessoryView = input
        } else {
            details.append(text("uninstall"))
        }
        dialog.informativeText = details.joined(separator: "\n\n")
        dialog.addButton(withTitle: text("cancel"))
        dialog.addButton(withTitle: text("removeButton"))
        guard dialog.runModal() == .alertSecondButtonReturn else {
            return
        }
        try checkVolumes(paths.map { $0.url })
        try ensureIdle(at: existing.folder.url)
        try plan.apply(home: home, confirmation: input.stringValue)
        if purge && existing.mode != .server {
            UserDefaults.standard.removePersistentDomain(forName: Removal.settings)
        }
        let done = NSAlert()
        done.messageText = text(purge ? "purged" : "removed")
        done.runModal()
    }

    // При повторном запуске сначала выбирают действие. Для проверки пакета
    // оставлен только прежний вариант с новой пустой папкой без диалогов.
    func run() throws {
        let args = CommandLine.arguments
        if args.count == 4 && args[1] == "--verify-install", let mode = Mode(rawValue: args[2]) {
            let path = URL(fileURLWithPath: args[3], isDirectory: true)
            guard !fm.fileExists(atPath: path.path) else {
                throw InstallError.foreignFolder
            }
            try install(mode, at: path, previous: nil)
            return
        }
        guard args.count == 1 else {
            throw InstallError.invalidArguments
        }
        let target = fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications/GrigDesk")
        let current = try Installation.read(at: target)
        let mode: Mode
        if let current {
            let versionInfo = [current.version, version].compactMap { $0 }.joined(separator: " → ")
            let details = [target.path, versionInfo, text(current.mode.rawValue),
                           text("selectOperation"), text("closeFirst")].joined(separator: "\n")
            guard let action = choose(Operation.allCases, title: text("manage"),
                                      details: details, button: "continueButton") else {
                return
            }
            if action == .uninstall || action == .purge {
                try remove(current, purge: action == .purge)
                return
            }
            if action == .change {
                let modes = Mode.allCases.filter { $0 != current.mode }
                guard let newMode = choose(modes, title: text("chooseMode"),
                                           details: target.path, button: "change") else {
                    return
                }
                mode = newMode
            } else {
                mode = current.mode
            }
            try current.check(action, selected: mode, candidate: version)
        } else {
            guard let first = choose(Mode.allCases, title: text("installTitle"),
                                     details: target.path, button: "install") else {
                return
            }
            mode = first
        }
        try install(mode, at: target, previous: current)
        NSWorkspace.shared.open(target)
    }

    // В Finder ошибку показываем на выбранном языке. В CI оставляем
    // ненулевой код возврата и причину, не открывая системного диалога.
    static func main() {
        let interactive = CommandLine.arguments.count == 1
        if interactive {
            NSApplication.shared.setActivationPolicy(.regular)
            NSApp.activate(ignoringOtherApps: true)
        }
        do {
            let installer = try Installer()
            try installer.run()
        } catch {
            if interactive {
                let dialog = NSAlert(error: error)
                if let failure = error as? InstallError, let installer = try? Installer() {
                    dialog.messageText = installer.text("manage")
                    dialog.informativeText = installer.text(failure.rawValue)
                }
                dialog.runModal()
            } else {
                FileHandle.standardError.write(Data("\(error)\n".utf8))
            }
            exit(1)
        }
    }
}
