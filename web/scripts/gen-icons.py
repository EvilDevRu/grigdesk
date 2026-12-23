#!/usr/bin/env python3
"""Создаёт производные иконки GrigDesk из утверждённых мастеров.

Без аргументов использует только docs/images/brand и не требует внешнего комплекта.
Для обновления мастеров: python3 -I web/scripts/gen-icons.py --kit /путь/к/комплекту.
Растры уменьшает Pillow LANCZOS, контуры SVG не растеризует и не меняет.
"""
import argparse
import base64
import json
import re
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import quote

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
BRAND = ROOT / 'docs/images/brand'
MASTERS = ('wordmark', 'wordmark-reversed', 'stacked', 'gd', 'gd-reversed',
           'gd-small', 'g-small', 'g-small-reversed', 'favicon-tile')
OLD_MASTERS = ('favicon', 'icon', 'mark', 'mark-light', 'mark-mono', 'mark-small')


def write(file: Path, text: str) -> None:
    """Записывает воспроизводимый UTF-8 и создаёт только каталоги результатов.
    Все пути задаёт генератор относительно корня репозитория.
    """
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding='utf-8')


def import_masters(kit: Path) -> None:
    """Копирует только утверждённую карту файлов, не весь внешний комплект.
    Запрещённые экспорты и локальные заметки в продукт не попадают.
    """
    sources = {f'grigdesk-{name}.svg': kit / f'grigdesk-{name}.svg' for name in MASTERS}
    sources.update({
        'grigdesk-app-icon.svg': kit / 'export/app/grigdesk-gd-reversed-app-icon.svg',
        'grigdesk-app-icon-1024.png': kit / 'export/app/grigdesk-gd-reversed-app-icon-1024.png',
        'grigdesk-maskable-512.png': kit / 'export/web/maskable-512.png',
    })
    missing = [str(source) for source in sources.values() if not source.is_file()]

    if missing:
        raise RuntimeError('В комплекте нет файлов: ' + ', '.join(missing))

    BRAND.mkdir(parents=True, exist_ok=True)
    for name, source in sources.items():
        shutil.copyfile(source, BRAND / name)


def paths(name: str) -> list[str]:
    """Берёт только готовые контуры мастера без пересчёта координат.
    Те же байты пути используются компонентами и вектором Android.
    """
    document = ET.parse(BRAND / f'grigdesk-{name}.svg')

    return [node.attrib['d'] for node in document.findall('.//{http://www.w3.org/2000/svg}path')]


def component(class_name: str) -> str:
    """Переносит цветной знак целиком, сохраняя контуры и преобразования мастера.
    Цвета граней фиксированы и не зависят от цвета текста в месте использования.
    """
    document = ET.parse(BRAND / 'grigdesk-app-icon.svg')
    contours = []
    declarations = []
    for index, node in enumerate(document.findall('.//{http://www.w3.org/2000/svg}path')):
        name = f'PART_{index}'
        mark = node.attrib['d']
        chunks = [mark[offset:offset + 85] for offset in range(0, len(mark), 85)]
        literal = f"const {name} = '" + chunks[0] + "'"
        literal += ''.join("\n  + '" + chunk + "'" for chunk in chunks[1:]) + ';'
        declarations.append(literal)
        transform = node.attrib.get('transform')
        attributes = f' :d="{name}" fill="{node.attrib["fill"]}"'
        if transform:
            attributes += f' transform="{transform}"'
        contours.append(f'    <path{attributes} />')
    body = '\n'.join(contours)
    script = '\n'.join(declarations)

    return f'''<template>
  <svg class="{class_name}" viewBox="0 0 256 256" aria-hidden="true" focusable="false">
{body}
  </svg>
</template>

<script setup lang="ts">
// L8 «Графит»: исходная G и две цветные плоскости из мастера приложения.
// Генератор сохраняет геометрию; место использования задаёт только размер.
{script}
</script>

<style scoped>
:where(.{class_name}) {{
  width: 1em;
  height: 1em;
  flex: none;
}}
</style>
'''


def icon_transform(node: ET.Element) -> tuple[str, str, str]:
    """Мастер задаёт перенос и необязательный равномерный масштаб.
    Незнакомое преобразование нельзя молча потерять при переносе контуров.
    """
    transform = node.get('transform', '')
    number = r'\d+(?:\.\d+)?'
    match = re.fullmatch(rf'translate\((-?{number}) (-?{number})\)(?: scale\(({number})\))?', transform)
    if not match:
        raise ValueError(f'Неизвестное преобразование знака: {transform}')

    return match.groups(default='1')


def qt_geometry() -> str:
    """Переносит в Qt общую форму двух граней и исходную букву G.
    Цвет торца выбирает палитра открытого окна, остальные заливки заданы мастером.
    """
    svg = ET.parse(BRAND / 'grigdesk-app-icon.svg').getroot()
    side, face, letter = svg.findall('./{http://www.w3.org/2000/svg}path')
    left, top, width, height = map(int, svg.attrib['viewBox'].split())
    dx, dy, scale = icon_transform(side)
    x, y, letter_scale = icon_transform(letter)

    if left or top or width != height or scale != '1' or face.get('transform'):
        raise ValueError('Изменилась система координат знака GrigDesk')
    if side.attrib['d'] != face.attrib['d'] or letter.get('data-brand') != 'original-g':
        raise ValueError('Изменилась структура слоёв знака GrigDesk')

    def contour(node: ET.Element) -> str:
        data = node.attrib['d']

        return '\n        + '.join(json.dumps(data[i:i + 64]) for i in range(0, len(data), 64))

    return f'''// Создано web/scripts/gen-icons.py из grigdesk-app-icon.svg.
pragma Singleton
import QtQuick

QtObject {{
    readonly property int size: {width}
    readonly property point offset: Qt.point({dx}, {dy})
    readonly property color faceColor: {json.dumps(face.attrib['fill'])}
    readonly property string plate: {contour(face)}

    readonly property point letterOrigin: Qt.point({x}, {y})
    readonly property real letterScale: {letter_scale}
    readonly property color letterColor: {json.dumps(letter.attrib['fill'])}
    readonly property string letter: {contour(letter)}
}}
'''


def android_foreground() -> str:
    """Помещает полный знак в центральный круг диаметром 66 dp adaptive-иконки.
    Вложенные группы сохраняют исходные переносы и равномерный масштаб буквы.
    """
    document = ET.parse(BRAND / 'grigdesk-app-icon.svg')
    contours = []
    for node in document.findall('.//{http://www.w3.org/2000/svg}path'):
        contour = f'        <path android:fillColor="{node.attrib["fill"]}"'
        contour += f' android:pathData="{node.attrib["d"]}" />'
        transform = node.attrib.get('transform', '')
        if transform:
            x, y, scale = icon_transform(node)
            contour = (f'        <group android:translateX="{x}" android:translateY="{y}"'
                       f' android:scaleX="{scale}" android:scaleY="{scale}">\n'
                       + contour + '\n        </group>')
        contours.append(contour)
    body = '\n'.join(contours)

    return f'''<?xml version="1.0" encoding="utf-8"?>
<!-- Сгенерировано web/scripts/gen-icons.py из мастера L8 «Графит». -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group android:scaleX="0.20" android:scaleY="0.20"
        android:translateX="28.4" android:translateY="28.4">
{body}
    </group>
</vector>
'''


def generate() -> None:
    """Создаёт все размеры из одного PNG, копирует встроенные URI и векторные контуры.
    Повторный запуск не меняет байты результата при неизменных мастерах и Pillow.
    """
    for name in OLD_MASTERS:
        (BRAND / f'grigdesk-{name}.svg').unlink(missing_ok=True)

    for source, target, colour in [('wordmark-reversed', 'wordmark-light', '#F2F3F5'),
                                   ('wordmark', 'wordmark-graphite', '#0B0D11')]:
        svg = (BRAND / f'grigdesk-{source}.svg').read_text(encoding='utf-8')
        write(BRAND / f'grigdesk-{target}.svg', svg.replace('fill="#000"', f'fill="{colour}"'))

    with Image.open(BRAND / 'grigdesk-app-icon-1024.png') as source:
        master = source.convert('RGBA')

    outputs = {
        ROOT / 'desktop/build/icon.png': 512,
        ROOT / 'desktop/build/window-icon.png': 64,
        ROOT / 'web/public/icon-96.png': 96,
        ROOT / 'web/public/icon-192.png': 192,
        ROOT / 'web/public/icon-512.png': 512,
    }

    for file, size in outputs.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        master.resize((size, size), Image.LANCZOS).save(file, format='PNG')

    shutil.copyfile(ROOT / 'web/public/icon-512.png', ROOT / 'bin/grigdesk.png')
    shutil.copyfile(BRAND / 'grigdesk-maskable-512.png', ROOT / 'web/public/icon-maskable-512.png')

    encoded = base64.b64encode((ROOT / 'web/public/icon-96.png').read_bytes()).decode('ascii')
    chunks = [encoded[index:index + 96] for index in range(0, len(encoded), 96)]
    literal = "export const NOTIFICATION_ICON = 'data:image/png;base64,'\n"
    literal += '\n'.join("  + '" + chunk + "'" for chunk in chunks) + ';\n'
    write(ROOT / 'web/src/shared/notificationIcon.ts',
          '// Иконка из web/public/icon-96.png входит в код как data URL.\n'
          '// Системному уведомлению не нужна cookie для загрузки защищённой статики.\n'
          + literal)

    favicon = (BRAND / 'grigdesk-favicon-tile.svg').read_text(encoding='utf-8')
    uri = 'data:image/svg+xml,' + quote(favicon, safe='')
    index = ROOT / 'web/index.html'
    html = index.read_text(encoding='utf-8')
    html, count = re.subn(r'(<link rel="icon" href=")[^"]*("\s*/>)',
                          lambda match: match[1] + uri + match[2], html)
    if count != 1:
        raise RuntimeError('В web/index.html должна быть одна встроенная иконка.')
    write(index, html)

    write(ROOT / 'web/src/shared/GrigDeskMark.vue', component('grigdesk-mark'))
    write(ROOT / 'client/ui/theme/MarkGeometry.qml', qt_geometry())
    client = ROOT / 'mobile/android/client/src/main/res'
    shutil.copyfile(ROOT / 'web/public/icon-512.png', client / 'drawable-nodpi/client_icon.png')
    write(client / 'drawable/ic_launcher_foreground.xml', android_foreground())
    write(client / 'values/ic_launcher_background.xml',
          '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
          '    <color name="ic_launcher_background">#0B0D11</color>\n</resources>\n')
    adaptive = ('<?xml version="1.0" encoding="utf-8"?>\n'
                '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '    <background android:drawable="@color/ic_launcher_background" />\n'
                '    <foreground android:drawable="@drawable/ic_launcher_foreground" />\n'
                '</adaptive-icon>\n')
    write(client / 'mipmap-anydpi-v26/ic_launcher.xml', adaptive)
    write(client / 'mipmap-anydpi-v26/ic_launcher_round.xml', adaptive)
    print('Иконки GrigDesk обновлены; favicon для встроенного использования:')
    print(uri)


def main() -> None:
    """Импорт внешнего комплекта выполняется лишь по явному аргументу.
    Обычная проверка воспроизводимости использует мастера самого репозитория.
    """
    parser = argparse.ArgumentParser(description='Производные знака GrigDesk')
    parser.add_argument('--kit', type=Path, help='Каталог утверждённого комплекта мастеров')
    args = parser.parse_args()

    if args.kit:
        import_masters(args.kit)
    generate()


if __name__ == '__main__':
    main()
