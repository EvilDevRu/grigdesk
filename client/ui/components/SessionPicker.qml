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
