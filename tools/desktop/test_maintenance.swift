import Foundation

@main
struct MaintenanceTest {
    static let fm = FileManager.default

    // Ожидаемые отказы проверяем по точной причине. Неожиданное исключение
    // должно прервать сборку так же, как незамеченная подмена.
    static func rejects(_ expected: InstallError, _ operation: () throws -> Void) throws {
        do {
            try operation()
            fatalError("Ожидался отказ \(expected)")
        } catch let error as InstallError {
            precondition(error == expected, "Ошибка \(error) вместо \(expected)")
        }
    }

    // Воспроизводим и прежнюю метку, и установку с версией. Никаких путей из
    // реального профиля процессу удаления не передаём.
    static func makeProgram(_ path: URL, version: String? = nil) throws -> Installation {
        try fm.createDirectory(at: path, withIntermediateDirectories: true)
        try Data("local".utf8).write(to: path.appendingPathComponent(Installation.marker))
        if let version {
            try Data(version.utf8).write(to: path.appendingPathComponent(Installation.versionFile))
        }
        guard let installed = try Installation.read(at: path) else {
            fatalError("Установка не обнаружена")
        }
        return installed
    }

    // Испытываем восстановление состава, отказ от отката, сохранение данных,
    // запрет очистки чужого профиля и подтверждение полного удаления.
    static func main() throws {
        let home = fm.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: home) }
        let target = home.appendingPathComponent("Applications/GrigDesk")
        let data = home.appendingPathComponent(".grigdesk")
        let profile = home.appendingPathComponent("Library/Application Support/GrigDesk/GrigDesk Qt")
        let outside = home.appendingPathComponent("external")
        let prefs = home.appendingPathComponent("Library/Preferences")
        let drafts = prefs.appendingPathComponent(Removal.settings + ".plist.drafts")
        for path in [data.appendingPathComponent("state"), profile, outside, prefs] {
            try fm.createDirectory(at: path, withIntermediateDirectories: true)
        }
        try Data("draft".utf8).write(to: drafts)

        let old = try makeProgram(target)
        precondition(old.mode == .local && old.version == nil)
        let keep = try Removal(installed: old, home: home, purge: false)
        try keep.apply(home: home, confirmation: "")
        precondition(!fm.fileExists(atPath: target.path))
        precondition([data, profile, drafts].allSatisfy { fm.fileExists(atPath: $0.path) })

        let current = try makeProgram(target, version: "0.2.9")
        try rejects(.damagedPackage) {
            try Installation.verifyPackage(at: target, mode: .local, version: "0.2.9")
        }
        for name in ["GrigDesk.app/Contents/MacOS/GrigDesk", "GrigDesk Server.command",
                     "backend/runtime/node/bin/node", "backend/server/desktop.cjs"] {
            let file = target.appendingPathComponent(name)
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("fixture".utf8).write(to: file)
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
        }
        try Installation.verifyPackage(at: target, mode: .local, version: "0.2.9")
        try current.check(.update, selected: .local, candidate: "0.2.10")
        try current.check(.repair, selected: .local, candidate: "0.2.9")
        try current.check(.change, selected: .remote, candidate: "0.2.9")
        try current.check(.change, selected: .server, candidate: "0.2.9")
        try rejects(.olderRelease) {
            try current.check(.update, selected: .local, candidate: "0.2.8")
        }
        try rejects(.matchingRelease) {
            try current.check(.repair, selected: .local, candidate: "0.2.10")
        }
        try rejects(.matchingRelease) {
            try current.check(.change, selected: .remote, candidate: "0.2.10")
        }
        try rejects(.sameMode) {
            try current.check(.change, selected: .local, candidate: "0.2.9")
        }

        let foreign = target.appendingPathComponent("important.txt")
        try Data("keep".utf8).write(to: foreign)
        try rejects(.foreignFolder) {
            _ = try Installation.read(at: target)
        }
        try fm.removeItem(at: foreign)

        // При удалении только одного компонента профиль другого приложения
        // отсутствует в списке даже при наличии обеих стандартных папок.
        let server = Installation(folder: current.folder, mode: .server, version: current.version)
        let client = Installation(folder: current.folder, mode: .remote, version: current.version)
        let serverOnly = try Removal(installed: server, home: home, purge: true)
        let clientOnly = try Removal(installed: client, home: home, purge: true)
        precondition(serverOnly.profiles.map { $0.url.path } == [data.path])
        precondition(clientOnly.profiles.map { $0.url.path } == [profile.path, drafts.path])
        let purge = try Removal(installed: current, home: home, purge: true)
        try rejects(.notConfirmed) {
            try purge.apply(home: home, confirmation: "yes")
        }
        let moved = home.appendingPathComponent("old-profile")
        try fm.moveItem(at: profile, to: moved)
        try fm.createSymbolicLink(at: profile, withDestinationURL: outside)
        try rejects(.foreignFolder) {
            try purge.apply(home: home, confirmation: "DELETE")
        }
        precondition([target, data, moved, outside, drafts].allSatisfy { fm.fileExists(atPath: $0.path) })
        try fm.removeItem(at: profile)
        try fm.moveItem(at: moved, to: profile)
        try fm.createSymbolicLink(at: profile.appendingPathComponent("link"), withDestinationURL: outside)
        try purge.apply(home: home, confirmation: "DELETE")
        precondition([target, data, profile, drafts].allSatisfy { !fm.fileExists(atPath: $0.path) })
        precondition(fm.fileExists(atPath: outside.path))
        print("Проверки обслуживания macOS пройдены")
    }
}
