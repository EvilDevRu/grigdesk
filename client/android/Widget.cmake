# Домашний экран обслуживается средствами Android. Подписи берём из тех же
# переводов, что и QML, даже когда процесс был создан только для фоновой работы.
set(widget_java src/local/grigdesk/qtpreview/PipelineWidget.java)
configure_file("android/${widget_java}.in" "${android_package}/${widget_java}" @ONLY)
foreach(resource IN ITEMS layout/pipeline_widget.xml xml/pipeline_widget_info.xml
        drawable/pipeline_widget_bg.xml drawable/ic_widget_refresh.xml)
    configure_file("android/res/${resource}" "${android_package}/res/${resource}" COPYONLY)
endforeach()

foreach(language IN ITEMS ru en)
    set(source "${CMAKE_CURRENT_SOURCE_DIR}/${catalogs}/${language}/qt.json")
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${source}")
    file(READ "${source}" translations)
    set(widget_xml "<resources>\n")
    foreach(key IN ITEMS pipeline pipeWaiting pipeStops widgetRunning widgetRefresh
            widgetNoMachine widgetOffline widgetLoading widgetUnlock widgetPair widgetUpdate)
        string(JSON text GET "${translations}" "${key}")
        string(REPLACE "&" "&amp;" text "${text}")
        string(REPLACE "<" "&lt;" text "${text}")
        string(REPLACE "'" "\\'" text "${text}")
        string(APPEND widget_xml "    <string name=\"gd_${key}\">${text}</string>\n")
    endforeach()
    string(APPEND widget_xml "    <string name=\"pipeline_widget_title\">@string/gd_pipeline</string>\n")
    string(APPEND widget_xml "</resources>\n")
    set(folder values)
    if(language STREQUAL "en")
        set(folder values-en)
    endif()
    file(CONFIGURE OUTPUT "${android_package}/res/${folder}/pipeline_widget.xml"
        CONTENT "${widget_xml}" @ONLY)
endforeach()
