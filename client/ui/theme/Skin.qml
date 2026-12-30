pragma Singleton
import QtQuick

QtObject {
    id: skin

    readonly property StyleOptions options: StyleOptions {}
    property var appearance: options.defaults
    property real zoom: 1
    property bool touch: Qt.platform.os === "android"
    readonly property bool desktopWindowChrome: supportsWindowChrome(Qt.platform.os)
    readonly property var hints: Qt.styleHints
    readonly property Colors colors: Colors {
        hints: skin.hints
        theme: skin.appearance.theme
        tint: skin.appearance.tint
        customAccent: skin.options.validAccent(skin.appearance.customAccent)
            ? skin.appearance.customAccent : ""
    }
    readonly property Dimensions sizes: Dimensions {
        touch: skin.touch
        density: skin.appearance.density
    }
    readonly property Typography text: Typography {
        typeface: skin.appearance.typeface
        weight: skin.appearance.weight
    }
    readonly property Spacing space: Spacing { step: skin.sizes.step }
    readonly property Radius radius: Radius { preset: skin.appearance.rounding }
    readonly property Motion motion: Motion { speed: skin.appearance.motion }
    readonly property Breakpoints limits: Breakpoints {}

    // В Qt.platform.os настольная macOS обозначается как osx.
    function supportsWindowChrome(platform) {
        return ["linux", "windows", "osx"].includes(platform)
    }
}
