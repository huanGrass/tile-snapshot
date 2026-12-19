"""Build the portable Windows package in a clean, temporary directory."""
from importlib.metadata import distribution
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile
import os
import platform
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
STRATEGY = Path('experiments/public_rollout')
APP = '羊了个羊截图选牌助手'


def make_icon(dest):
    from PIL import Image
    from PySide6.QtGui import QImage, QPainter
    from PySide6.QtSvg import QSvgRenderer
    from experiments.public_rollout.screen_widgets import illustration, svg

    image = QImage(256, 256, QImage.Format.Format_RGBA8888)
    image.fill(0)
    painter = QPainter(image)
    QSvgRenderer(svg(illustration(), '0 -8 80 80')).render(painter)
    painter.end()
    art = Image.frombytes('RGBA', (256, 256), bytes(image.constBits()))
    art.save(dest, sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])


def notices(folder, node_version):
    folder.mkdir()
    shutil.copyfile(Path(sys.base_prefix) / 'LICENSE.txt', folder / 'Python.txt')
    sources = {
        'Node.txt': f'https://raw.githubusercontent.com/nodejs/node/{node_version}/LICENSE',
        'LGPL-3.0.txt': 'https://www.gnu.org/licenses/lgpl-3.0.txt',
        'GPL-3.0.txt': 'https://www.gnu.org/licenses/gpl-3.0.txt',
    }
    cache = os.environ.get('TILE_LICENSE_DIR')
    for name, url in sources.items():
        if cache:
            local = f'node-{node_version}-LICENSE.txt' if name == 'Node.txt' else name
            data = (Path(cache) / local).read_bytes()
        else:
            with urlopen(url, timeout=30) as response:
                data = response.read()
        if len(data) < 1000 or b'license' not in data[:200].lower() or data.lstrip().startswith(b'<'):
            raise ValueError(f'请检查许可文件 {url}')
        (folder / name).write_bytes(data)
    versions = [f'Node.js {node_version}', f'Python {platform.python_version()}']
    for name in ('windows-capture', 'numpy', 'opencv-python', 'Pillow', 'PySide6-Essentials',
                 'shiboken6', 'PyInstaller'):
        dist = distribution(name)
        versions.append(f'{name} {dist.version}')
        for rel in dist.files or ():
            if not rel.parts[0].endswith('.dist-info') or rel.name.startswith('LicenseRef-Qt-Commercial'):
                continue
            if 'licenses' in rel.parts or rel.name.lower().startswith(('license', 'licence', 'copying')):
                target = folder / name / Path(*rel.parts[1:])
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(dist.locate_file(rel), target)
    versions += [
        '', 'Qt, PySide6 and Shiboken are distributed as shared libraries under LGPLv3.',
        'Corresponding source packages for the listed Qt for Python version and Qt:',
        'https://download.qt.io/official_releases/QtForPython/',
        'https://download.qt.io/official_releases/qt/',
    ]
    (folder / 'VERSIONS.txt').write_text('\n'.join(versions) + '\n', encoding='utf-8')


def build():
    if sys.platform != 'win32' or platform.machine().lower() not in ('amd64', 'x86_64') or sys.maxsize < 2**32:
        raise SystemExit('请在 Windows x64 上使用 64 位 Python 构建。')
    node = shutil.which('node.exe')
    if not node:
        raise SystemExit('请安装 Node.js 22 或 24 后再构建。')
    node_version = subprocess.check_output([node, '--version'], text=True).strip()
    if not re.fullmatch(r'v(22|24)\.\d+\.\d+', node_version):
        raise SystemExit(f'不支持此版本的 Node.js {node_version}')
    version = re.search(r'^\*\*(v\d+\.\d+\.\d+(?:-rc\.\d+)?) · ',
                        (ROOT / 'README.md').read_text(encoding='utf-8'), re.M)[1]
    name = f'tile-snapshot-{version}-win-x64'
    out = ROOT / 'dist'
    out.mkdir(exist_ok=True)
    dest = out / (name + '.zip')
    if dest.exists():
        raise SystemExit(f'已有同名压缩包，请先将它移走。\n{dest}')

    with TemporaryDirectory() as tmp:
        work = Path(tmp)
        icon = work / 'app.ico'
        make_icon(icon)
        notices(work / 'licenses', node_version)
        subprocess.run([
            sys.executable, '-m', 'PyInstaller', '--windowed', '--onedir', '--noupx',
            '--name', APP, '--icon', str(icon), '--specpath', tmp, '--workpath', str(work / 'build'),
            '--distpath', str(work / 'output'), '--log-level', 'WARN',
            '--add-data', f'{ROOT / STRATEGY / "*.mjs"}{os.pathsep}{STRATEGY}',
            '--add-data', f'{ROOT / STRATEGY / "supply_settings.json"}{os.pathsep}{STRATEGY}',
            str(ROOT / 'main.py'),
        ], cwd=ROOT, check=True)
        app = work / 'output' / APP
        runtime = app / '_internal' / 'runtime'
        runtime.mkdir()
        shutil.copyfile(node, runtime / 'node.exe')
        shutil.copytree(work / 'licenses', app / 'licenses')
        for doc in ('README.md', 'LICENSE'):
            shutil.copyfile(ROOT / doc, app / doc)
        # Archive the new build only. Never traverse a previous installation or its data.
        with ZipFile(dest, 'x', compression=ZIP_DEFLATED) as archive:
            for file in sorted(app.rglob('*')):
                if file.is_file():
                    archive.write(file, Path(name) / file.relative_to(app))
    print(dest)


if __name__ == '__main__':
    build()
