"""Double-click launcher for a source checkout on Windows."""
from pathlib import Path
import ctypes
import subprocess
import sys


def launch():
    script = Path(__file__).resolve()
    env = script.parent / '.venv'
    pythonw = env / 'Scripts' / 'pythonw.exe'
    if pythonw.is_file() and Path(sys.prefix).resolve() != env.resolve():
        subprocess.Popen([str(pythonw), '-B', '-X', 'utf8', str(script)],
                         cwd=script.parent, creationflags=subprocess.CREATE_NO_WINDOW)
        return 0
    from main import main
    return main()


if __name__ == '__main__':
    try:
        raise SystemExit(launch())
    except Exception as exc:
        ctypes.windll.user32.MessageBoxW(
            None, f'无法启动羊了个羊截图选牌助手。请按 README 安装源码版依赖，或使用完整的 Windows 免安装版。\n\n{exc}',
            '羊了个羊截图选牌助手', 0x10)
        raise SystemExit(1)
