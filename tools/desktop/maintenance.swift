import Foundation

enum Mode: String, CaseIterable {
    case local, remote, server
}

enum Operation: String, CaseIterable {
    case update, repair, change, uninstall, purge
}

enum InstallError: String, Error {
    case invalidArguments = "invalid"
    case foreignFolder = "unknownFiles"
    case damagedPackage = "integrity"
    case unsafeProfile, busy, olderRelease, matchingRelease, sameMode, notConfirmed, partialPurge
}

private let fm = FileManager.default

// Снимок имени и inode отличает прежнюю папку от подмены во время диалога.
// Отсутствие допустимо только при первом запуске или для необязательных данных.
struct OwnedPath: Equatable {
    let url: URL
    let device: UInt64
    let inode: UInt64

    static func read(_ url: URL, type: FileAttributeType) throws -> OwnedPath? {
        let attributes: [FileAttributeKey: Any]
        do {
            attributes = try fm.attributesOfItem(atPath: url.path)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        } catch CocoaError.fileNoSuchFile {
            return nil
        }
        guard url.resolvingSymlinksInPath().path == url.path,
              attributes[.type] as? FileAttributeType == type,
              (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
              let device = attributes[.systemNumber] as? NSNumber,
              let inode = attributes[.systemFileNumber] as? NSNumber else {
            throw InstallError.foreignFolder
        }
        return OwnedPath(url: url, device: device.uint64Value, inode: inode.uint64Value)
    }
}

struct Installation: Equatable {
    static let marker = ".grigdesk-install"
    static let versionFile = ".grigdesk-version"
    let folder: OwnedPath
    let mode: Mode
    let version: String?

    // Старый установщик оставлял только режим. Допускаем такие копии,
    // но никогда не принимаем за установку просто одноимённую папку.
    static func read(at target: URL) throws -> Installation? {
        guard let folder = try OwnedPath.read(target, type: .typeDirectory) else {
            return nil
        }
        let file = target.appendingPathComponent(marker)
        guard try OwnedPath.read(file, type: .typeRegular) != nil,
              let mode = Mode(rawValue: try String(contentsOf: file, encoding: .utf8)) else {
            throw InstallError.foreignFolder
        }
        var allowed: Set<String> = [marker, versionFile, "LICENSE", ".DS_Store"]
        if mode != .server {
            allowed.insert("GrigDesk.app")
        }
        if mode != .remote {
            allowed.formUnion(["backend", "GrigDesk Server.command"])
        }
        let names = try fm.contentsOfDirectory(atPath: target.path)
        guard allowed.isSuperset(of: names) else {
            throw InstallError.foreignFolder
        }
        for name in names {
            let folder = name == "backend" || name == "GrigDesk.app"
            let path = target.appendingPathComponent(name)
            guard try OwnedPath.read(path, type: folder ? .typeDirectory : .typeRegular) != nil else {
                throw InstallError.foreignFolder
            }
        }
        let version = try installedVersion(target, names: names)
        return Installation(folder: folder, mode: mode, version: version)
    }

    // В прежних комплектах номер берётся из файла сервера или Info.plist окна.
    // Повреждение одного компонента не мешает восстановлению по метке установщика.
    private static func installedVersion(_ target: URL, names: [String]) throws -> String? {
        if names.contains(versionFile) {
            return try String(contentsOf: target.appendingPathComponent(versionFile), encoding: .utf8)
        }
        let backend = target.appendingPathComponent("backend/VERSION")
        if let text = try? String(contentsOf: backend, encoding: .utf8) {
            return text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let plist = target.appendingPathComponent("GrigDesk.app/Contents/Info.plist")
        if let data = try? Data(contentsOf: plist),
           let values = try? PropertyListSerialization.propertyList(from: data,
                                                                    format: nil) as? [String: Any] {
            return values["CFBundleShortVersionString"] as? String
        }
        return nil
    }

    // Удачная распаковка ещё не гарантирует присутствия основных файлов.
    // Проверяем новый набор до замены, оставляя прежний пригодным для ремонта.
    static func verifyPackage(at directory: URL, mode: Mode, version: String) throws {
        guard let candidate = try read(at: directory),
              candidate.mode == mode, candidate.version == version else {
            throw InstallError.damagedPackage
        }
        var commands: [String] = []
        if mode != .server {
            commands.append("GrigDesk.app/Contents/MacOS/GrigDesk")
        }
        if mode != .remote {
            commands += ["backend/runtime/node/bin/node", "GrigDesk Server.command"]
            let server = directory.appendingPathComponent("backend/server/desktop.cjs")
            guard try OwnedPath.read(server, type: .typeRegular) != nil else {
                throw InstallError.damagedPackage
            }
        }
        for name in commands {
            let file = directory.appendingPathComponent(name)
            guard try OwnedPath.read(file, type: .typeRegular) != nil,
                  fm.isExecutableFile(atPath: file.path) else {
                throw InstallError.damagedPackage
            }
        }
    }

    // Выбор нового режима возможен только через отдельное действие.
    // Для ремонта берём тот же выпуск, а обновление не допускает отката.
    func check(_ operation: Operation, selected: Mode, candidate: String) throws {
        if operation == .purge || operation == .uninstall {
            return
        }
        if operation == .change && selected == mode {
            throw InstallError.sameMode
        }
        if operation != .change && selected != mode {
            throw InstallError.invalidArguments
        }
        if let version {
            if version.compare(candidate, options: .numeric) == .orderedDescending {
                throw InstallError.olderRelease
            }
            if operation != .update && version != candidate {
                throw InstallError.matchingRelease
            }
        }
    }
}

struct Removal: Equatable {
    static let settings = "com.grigdesk.GrigDesk Qt"
    let installed: Installation
    let profiles: [OwnedPath]
    let purge: Bool

    // Набор путей вычисляется из домашнего каталога пользователя. Произвольные
    // переменные окружения, внешние проекты и каталоги других приложений не входят.
    init(installed: Installation, home: URL, purge: Bool) throws {
        self.installed = installed
        self.purge = purge
        var selected: [OwnedPath] = []
        if purge && installed.mode != .remote {
            let server = home.appendingPathComponent(".grigdesk")
            if let data = try OwnedPath.read(server, type: .typeDirectory) {
                let names = try fm.contentsOfDirectory(atPath: server.path)
                let known = try ["state", "chats"].contains { name in
                    try OwnedPath.read(server.appendingPathComponent(name), type: .typeDirectory) != nil
                }
                guard names.isEmpty || known else {
                    throw InstallError.unsafeProfile
                }
                selected.append(data)
            }
        }
        if purge && installed.mode != .server {
            for parent in ["Application Support", "Caches"] {
                let profile = home.appendingPathComponent("Library/\(parent)/GrigDesk/GrigDesk Qt")
                if let path = try OwnedPath.read(profile, type: .typeDirectory) {
                    selected.append(path)
                }
            }
            for suffix in [".plist", ".plist.drafts"] {
                let preferences = home.appendingPathComponent("Library/Preferences/\(Self.settings)\(suffix)")
                if let path = try OwnedPath.read(preferences, type: .typeRegular) {
                    selected.append(path)
                }
            }
        }
        profiles = selected
    }

    // После подтверждения снова проверяем все цели. Сначала изолируем объекты
    // под соседними именами, чтобы при отказе переноса вернуть прежние пути.
    func apply(home: URL, confirmation: String) throws {
        if purge && confirmation != "DELETE" {
            throw InstallError.notConfirmed
        }
        guard try Installation.read(at: installed.folder.url) == installed,
              try Removal(installed: installed, home: home, purge: purge) == self else {
            throw InstallError.foreignFolder
        }
        let paths = [installed.folder] + profiles
        var moved: [(URL, URL)] = []
        do {
            for item in paths {
                let parent = item.url.deletingLastPathComponent()
                let reserve = parent.appendingPathComponent(".grigdesk-removed-\(UUID().uuidString)")
                try fm.moveItem(at: item.url, to: reserve)
                moved.append((reserve, item.url))
                let attributes = try fm.attributesOfItem(atPath: reserve.path)
                guard (attributes[.systemNumber] as? NSNumber)?.uint64Value == item.device,
                      (attributes[.systemFileNumber] as? NSNumber)?.uint64Value == item.inode else {
                    throw InstallError.foreignFolder
                }
            }
        } catch {
            for (reserve, original) in moved.reversed() {
                try? fm.moveItem(at: reserve, to: original)
            }
            throw error
        }
        for (reserve, _) in moved {
            do {
                try fm.removeItem(at: reserve)
            } catch {
                throw InstallError.partialPurge
            }
        }
    }
}
