#!/usr/bin/env python3
"""Обновляет ресурсы GrigDesk из утверждённого icon.svg без сборки приложения."""
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path


BRAND = Path(__file__).resolve().parent
RES = BRAND.parent / 'android/res'
SVG = 'http://www.w3.org/2000/svg'


def android_background(document: ET.ElementTree) -> None:
    """Расширяем фон с видимых 72 до 108 dp для движения слоёв под системной маской.
    Птица рисуется отдельно, а форму и скругление задаёт рабочий стол телефона.
    """
    root = document.getroot()
    root.remove(root.find(f'{{{SVG}}}path'))
    root.find(f'{{{SVG}}}g').attrib.pop('clip-path')
    root.set('viewBox', '-64 -64 384 384')
    ET.register_namespace('', SVG)
    target = RES / 'drawable-nodpi/ic_sky.png'
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as directory:
        sky = Path(directory) / 'sky.svg'
        document.write(sky, encoding='utf-8')
        subprocess.run(['gdk-pixbuf-thumbnailer', '-s', '432', sky, target], check=True)


def generate() -> None:
    """Настольная иконка содержит все слои, вектор Android — только знак.
    Статические SVG для сайта и документации используют тот же контур без пересчёта координат.
    """
    master = BRAND / 'icon.svg'
    document = ET.parse(master)
    bird = document.find(f'{{{SVG}}}path').attrib
    path = bird['d']
    color = bird['fill']

    subprocess.run(['gdk-pixbuf-thumbnailer', '-s', '512', master, BRAND.parent.parent / 'bin/grigdesk.png'], check=True)
    android_background(document)

    for name, ink in [('swift', color), ('swift-ink', '#12131A')]:
        (BRAND / f'{name}.svg').write_text(f'''<svg xmlns="{SVG}" viewBox="0 0 256 256">
  <path fill="{ink}" fill-rule="evenodd"
        d="{path}"/>
</svg>
''', encoding='utf-8')

    # Android использует цветной вектор для запуска и его альфа-канал в строке состояния.
    # Отступ в 24 % с каждой стороны помещает концы крыльев в безопасный круг 66 из 108 dp.
    (RES / 'drawable').mkdir(parents=True, exist_ok=True)
    (RES / 'mipmap-anydpi-v26').mkdir(parents=True, exist_ok=True)

    (RES / 'drawable/ic_swift.xml').write_text(f'''<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="256"
    android:viewportHeight="256">
    <path
        android:fillColor="{color}"
        android:fillType="evenOdd"
        android:pathData=
            "{path}"/>
</vector>
''', encoding='utf-8')
    (RES / 'mipmap-anydpi-v26/ic_launcher.xml').write_text('''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_sky"/>
    <foreground>
        <inset android:drawable="@drawable/ic_swift" android:inset="24%"/>
    </foreground>
</adaptive-icon>
''', encoding='utf-8')


if __name__ == '__main__':
    generate()
