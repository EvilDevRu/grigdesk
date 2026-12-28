pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RouteForm {
    id: setup
    readonly property var options: feed.options
    readonly property var route: options?.routeOptions?.[view.route]
    readonly property bool delivery: route?.deliveryMode === "publish"
    readonly property bool instrument: !!route?.instrumentationRequired
    readonly property var repositories: options?.repositories || []
    readonly property bool missing: delivery && (!repositories.length
        || repositories.some(repo => !repo.targetBranch))
    readonly property var session: panel.session
    readonly property string key: session.scope(feed.task, options)
    readonly property bool blocked: session.blocked(feed.task)
    readonly property bool starting: !!options?.autoStart
    readonly property var targets: repositories.map(repo => repo.name + "  →  " + repo.targetBranch)
    readonly property var criteria: lines(scope.text).concat(check.instruction ? [check.instruction] : [])
    readonly property bool excessive: criteria.length > 100 || criteria.some(line => line.length > 2000)
    property string runner: ""
    property bool remember: session.choices.get(key) === view.route
    property bool advanced: false
    heading: starting ? labels.routeBefore : labels.routeBeforeQueue
    description: (view.row?.title || view.route) + "   ·   " + view.count(view.row)
    submitName: "route-launch"
    submitIcon: blocked ? "pipeline" : starting ? "play" : "plus"
    submitText: blocked ? labels.routeToPipeline : starting ? labels.routeStart : labels.routeQueue
    allowed: blocked || (feed.canWrite && feed.preview && !!route && !options?.profileContractError
        && !missing && !excessive && ["publish", "disabled"].includes(route?.deliveryMode)
        && (!check.needed || !!check.instruction) && diagnosis.valid)
    onAccepted: launch()

    function lines(text) {
        return text.split("\n").map(line => line.trim()).filter(Boolean)
    }

    // Всё, кроме напоминания для похожих задач, относится к одному
    // запуску. Публикация маршрута и запись настроек проекта сюда не входят.
    function launch() {
        if (blocked) {
            session.pipeline({task: feed.task, profile: feed.profile}, {})
            return
        }
        const launch = {
            stamp: options.expectedLaunch,
            autoStart: options.autoStart,
            runner,
            criteria: setup.criteria,
            files: instrument ? lines(diagnosis.files) : [],
            diagnosis: instrument ? {kind: diagnosis.kind, signal: diagnosis.symptomText} : {},
            environment: feed.environment,
            command: check.needed ? check.selected?.id || "" : ""
        }
        session.submit({
            kind: "launch",
            task: feed.task,
            profile: feed.profile,
            route: view.route,
            catalog: options.catalogHash,
            launch
        }, {options, choice: remember ? view.route : ""})
    }

    fields: [
        Paragraph {
            visible: !setup.starting || setup.blocked
            text: setup.blocked ? setup.labels.routeUnknownLaunch : setup.labels.routePaused
            color: Skin.colors.pending
        },
        Paragraph {
            visible: !!setup.options?.profileContractError || setup.missing
            text: setup.options?.profileContractError || setup.labels.routeMissingBranch
            color: Skin.colors.warn
        },
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Glyph {
                name: "sandboxes"
                ink: Skin.colors.accent
            }
            Paragraph {
                text: setup.labels.routeEnv + "  ·  "
                    + (setup.feed.catalog.project(setup.feed.profile)?.title || setup.feed.profile)
                font.weight: Skin.text.bold
                font.pixelSize: Skin.text.label
                color: Skin.colors.ink
            }
        },
        Paragraph {
            text: setup.view.fields.map(row => row[2]).join("    ·    ") + "\n" + setup.view.intro
        },
        RouteCheck {
            id: check
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            panel: setup.panel
        },
        Separator { Layout.fillWidth: true },
        Paragraph {
            text: !setup.delivery ? setup.labels.routeNoPublish
                : [setup.labels.routePublishMode].concat(setup.targets)
                    .concat(setup.options?.taskComment ? [setup.labels.routePostComment] : []).join("\n")
            color: setup.delivery ? Skin.colors.pending : Skin.colors.soft
        },
        Paragraph {
            visible: !!setup.view.gates.length
            text: setup.labels.routeGates + " · " + setup.view.gates.map(node => node.label).join(", ")
        },
        LaunchDiagnosis {
            id: diagnosis
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            setup: setup
        },
        DeskButton {
            objectName: "route-advanced"
            symbol: setup.advanced ? "up" : "down"
            text: setup.labels.routeCriteria + "  ·  " + setup.labels.routeRunner
            flatStyle: true
            ink: Skin.colors.accent
            onClicked: setup.advanced = !setup.advanced
        },
        MultilineInput {
            id: scope
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredHeight: Skin.sizes.routePrompt
            label: setup.labels.routeEditCriteria
            fieldName: "route-criteria"
            visible: setup.advanced || !!setup.options?.scopeSuggestion?.criteria?.length
            text: (setup.options?.scopeSuggestion?.criteria || []).join("\n")
        },
        Paragraph {
            visible: setup.excessive
            text: setup.labels.routeCriteriaLimit
            color: Skin.colors.warn
        },
        Paragraph {
            visible: !!setup.options?.scopeSuggestion?.skip?.length
            text: setup.labels.routeSkip + "\n" + (setup.options?.scopeSuggestion?.skip || []).join("\n")
            color: Skin.colors.muted
        },
        Choice {
            objectName: "route-runner"
            visible: setup.advanced
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            label: setup.labels.routeRunner
            items: [{id: "", label: [setup.labels.routeByProfile, setup.options?.defaultRunner]
                .filter(Boolean).join("  ·  ")}].concat((setup.options?.runners || []).map(id => ({
                    id, label: setup.view.provider(id)
                })))
            value: setup.runner
            onPicked: id => setup.runner = id
        },
        RowLayout {
            visible: !!setup.key
            Layout.fillWidth: true
            DeskToggle {
                objectName: "route-remember"
                label: setup.labels.routeRemember
                checked: setup.remember
                onClicked: setup.remember = !setup.remember
            }
            Paragraph {
                text: setup.labels.routeRemember
            }
        }
    ]
}
