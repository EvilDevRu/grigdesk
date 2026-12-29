import QtQuick

DeskButton {
    required property var runtime

    property var profile: null
    readonly property var sessions: runtime.sessions
    readonly property var choices: profile ? forProfile(profile) : []

    signal picked(var session)
    signal newSession(var profile)

    visible: !!profile
    symbol: "back"
    alignLeft: true
    flatStyle: true
    onClicked: back()
    onSessionsChanged: {
        if (profile && !forProfile(profile).length) {
            back()
        }
    }

    function forProfile(entry) {
        return sessions.filter(session => runtime.belongsTo(session, entry))
    }

    /**
     * В обоих каталогах первым идёт проект чата. Внутри проекта сохраняем
     * заданный разделом порядок, в том числе сессии перед профилями БД.
     */
    function groupByProject(entries, current) {
        const groups = new Map([[current, []]])

        for (const item of entries) {
            if (!groups.has(item.projectId)) {
                groups.set(item.projectId, [])
            }
            groups.get(item.projectId).push(item)
        }

        return groups.values()
    }

    /**
     * Только однозначное совпадение позволяет сразу вернуться к работе.
     * Несколько входов показываем в самом каталоге с исходной нумерацией.
     */
    function choose(entry) {
        const matches = forProfile(entry)

        if (!matches.length) {
            newSession(entry)
        } else if (matches.length === 1) {
            picked(matches[0])
        } else {
            profile = entry
        }
    }

    function back() {
        const choosing = !!profile

        profile = null
        return choosing
    }
}
