import QtQuick

QtObject {
    property string title: ""
    property string description: ""
    property string reason: ""
    property real confidence: -1
    property real at: -1
    property var segments: []
    property var frame: null
    property var clip: null
    property bool includeFrame: !!frame
    property bool includeClip: false
    property int window: 15
    property string clipError: ""
    property string responsible: ""
    property string creator: ""
    property string group: ""
    property int priority: 1
    property string created: ""
    property string createdOn: ""
    property string error: ""
    readonly property bool locked: !!created || error === "boardUnconfirmed"

    // Идентификаторы проектов и людей локальны для драйвера. При смене
    // источника нельзя сохранить даже совпадающий номер назначения.
    function clearAssignment() {
        if (!created) {
            responsible = ""
            creator = ""
            group = ""
            if (!locked) {
                error = ""
            }
        }
    }

    // Формируем независимый снимок именно тех полей, которые видны при
    // подтверждении. Правки другого черновика уже не изменят эту запись.
    function fields(attachments) {
        return {
            priority: priority,
            creator: creator,
            responsible: responsible,
            frame: attachments && includeFrame && frame ? frame.name : "",
            clip: attachments && includeClip && clip ? clip.name : ""
        }
    }
}
