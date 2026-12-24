pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: view
    required property var session
    property var draft: null
    property bool expanded: false
    property bool hidePicture: false
    property bool hideTrack: false
    property real localTime: start
    property int part: 0
    property bool demoPlaying: false
    readonly property var clock: session.clock
    readonly property var labels: session.labels
    readonly property var parts: session.queue.parts
    readonly property var media: surface.item
    readonly property bool playable: session.demo || (!!media && !media.failed)
    readonly property bool playing: session.demo ? demoPlaying : !!media?.playing
    readonly property real start: draft ? draft.clip?.from ?? Math.max(0, draft.at - 15) : 0
    readonly property real end: draft ? draft.clip?.to ?? Math.min(clock.length, draft.at + 15) : clock.length
    readonly property real position: draft ? localTime : clock.position
    readonly property int controlHeight: Skin.sizes.button + Skin.space.md
        + (draft || hideTrack ? 0 : Skin.sizes.videoTimeline)
    readonly property bool ready: parts.length > 0 && end > start
    signal expand()

    color: Skin.colors.panel
    clip: true
    radius: Skin.radius.card
    implicitHeight: width * 9 / 16 + controlHeight
    Component.onCompleted: prepare()
    onDraftChanged: Qt.callLater(prepare)
    onStartChanged: Qt.callLater(prepare)

    // Прослушивание фрагмента не меняет позицию всей встречи. Возвращаясь
    // к задаче, открываем её метку и ждём явного запуска человеком.
    function prepare() {
        if (ready) {
            open(draft ? draft.at : clock.position, false)
        }
    }

    // Переводим общую метку в локальное время одной части. При точном
    // попадании на границу выбираем начало следующего файла.
    function open(value, resume) {
        if (!ready) {
            return
        }
        const at = Math.max(start, Math.min(end, value))
        let index = 0
        while (index + 1 < parts.length && parts[index + 1].offset <= at) {
            index++
        }
        part = index
        setTime(at)
        if (session.demo) {
            demoPlaying = resume
        } else if (media) {
            media.open(parts[part].url, at - parts[part].offset, resume)
        }
    }

    function setTime(value) {
        if (draft) {
            localTime = value
        } else {
            clock.position = value
        }
    }

    function move(value) {
        open(value, playing)
    }

    // После окончания начинаем с границы текущего диапазона.
    // В демонстрации время меняет таймер без медиафайла.
    function toggle() {
        if (position >= end && !playing) {
            open(start, true)
        } else if (session.demo) {
            demoPlaying = !playing
        } else if (media) {
            media.play(!playing)
        }
    }

    // Дошли до границы выбранного фрагмента или конца встречи.
    // Другая часть не должна начать играть за пределами предпросмотра.
    function tick(seconds) {
        if (seconds >= end) {
            demoPlaying = false
            if (media) {
                media.play(false)
            }
            setTime(end)
        } else {
            setTime(seconds)
        }
    }

    // Плеер сообщает о конце локального файла. Переходим к следующему
    // только если он всё ещё входит в выбранный отрезок встречи.
    function nextPart() {
        const next = parts[part + 1]
        if (next && next.offset < end) {
            open(next.offset, true)
        } else {
            setTime(end)
        }
    }

    Connections {
        target: view.clock
        enabled: !view.draft
        function onJump(seconds) {
            view.move(seconds)
        }
    }
    Timer {
        interval: 200
        repeat: true
        running: view.demoPlaying && view.visible
        onTriggered: view.tick(view.position + interval / 1000 * view.clock.rate)
    }

    Item {
        id: picture
        width: parent.width
        height: Math.max(0, parent.height - view.controlHeight)
        visible: !view.hidePicture
        clip: true

        Image {
            anchors.fill: parent
            visible: view.session.demo
            source: visible ? "demo.jpg" : ""
            fillMode: Image.PreserveAspectFit
        }

        Loader {
            id: surface
            anchors.fill: parent
            active: !view.session.demo && view.session.multimedia && view.ready
            source: "../../components/MediaSurface.qml"
            onLoaded: view.prepare()
        }
        Binding {
            target: view.media
            when: !!view.media
            property: "volume"
            value: view.clock.volume
        }
        Binding {
            target: view.media
            when: !!view.media
            property: "muted"
            value: view.clock.muted
        }
        Binding {
            target: view.media
            when: !!view.media
            property: "rate"
            value: view.clock.rate
        }
        Connections {
            target: view.media
            function onTick(seconds) {
                if (view.parts[view.part]) {
                    view.tick(seconds + view.parts[view.part].offset)
                }
            }
            function onEnded() {
                view.nextPart()
            }
        }

        ColumnLayout {
            anchors.centerIn: parent
            width: parent.width - Skin.space.xl * 2
            spacing: Skin.space.md
            visible: !view.playable || !!view.media?.audioOnly
            Glyph {
                Layout.alignment: Qt.AlignHCenter
                name: view.playable ? "pulse" : "video"
                size: Skin.sizes.avatar
                ink: Skin.colors.accent
            }
            Caption {
                Layout.fillWidth: true
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                color: Skin.colors.soft
                text: view.playable ? view.labels.videoAudio
                    : view.media?.failed ? view.labels.videoPlaybackError : view.labels.videoNoPlayer
            }
        }
        MouseArea {
            anchors.fill: parent
            enabled: view.playable && view.ready
            cursorShape: Qt.PointingHandCursor
            onClicked: view.toggle()
        }
    }

    SpeechTrack {
        id: track
        objectName: "videoTrack"
        visible: !view.draft && !view.hideTrack
        x: Skin.space.xl
        width: parent.width - 2 * x
        y: picture.height
        session: view.session
        start: view.start
        end: view.end
        position: view.position
        onSeek: at => view.move(at)
    }

    PlayerControls {
        anchors.bottom: parent.bottom
        anchors.bottomMargin: Skin.space.xs
        x: Skin.space.lg
        width: parent.width - x * 2
        player: view
    }
}
