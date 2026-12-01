"""Windows team setup: py -3.12 scripts/team.py setup | start."""
import argparse
import ipaddress
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


# Same rules as python-dotenv (used by the server): optional "export ",
# quoted values with escapes, and " # comment" after the value.
_ENV_LINE = re.compile(r'^([ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.]*)[ \t]*=[ \t]*)([^\r\n]*)$')
_QUOTED = {"'": (re.compile(r"'((?:\\.|[^'\\])*)'"), re.compile(r"\\([\\'])")),
           '"': (re.compile(r'"((?:\\.|[^"\\])*)"'), re.compile(r"""\\([\\'"abfnrtv])"""))}
_ESCAPES = {'a': '\a', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t', 'v': '\v'}


def split_env_value(raw):
    """Return (value, trailing comment) or None when dotenv would skip the line."""
    if raw[:1] in _QUOTED:
        quoted, escape = _QUOTED[raw[0]]
        match = quoted.match(raw)
        rest = raw[match.end():] if match else ''
        if not match or not re.fullmatch(r'[ \t]*(?:#.*)?', rest):
            return None
        return escape.sub(lambda m: _ESCAPES.get(m[1], m[1]), match[1]), rest
    comment = re.search(r'\s+#.*', raw)
    if comment:
        return raw[:comment.start()].rstrip(), raw[comment.start():]
    return raw.rstrip(), ''


def read_env(path):
    values = {}
    for line in path.read_text(encoding='utf-8-sig').splitlines():
        match = _ENV_LINE.match(line)
        parsed = match and split_env_value(match[3])
        if parsed:
            values[match[2]] = parsed[0]
    return values


def write_text_atomic(path, text):
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=path.name + '.', suffix='.tmp')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='') as file:
            file.write(text)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp, path)
    except BaseException:
        try:
            os.unlink(temp)
        except OSError:
            pass
        raise


def set_env(path, key, value):
    if '\n' in value or '\r' in value:
        raise ValueError('Settings must be a single line.')
    with open(path, encoding='utf-8', newline='') as file:
        text = file.read()
    bom = '\ufeff' if text.startswith('\ufeff') else ''
    lines = text[len(bom):].splitlines(keepends=True)
    found = False
    for index, line in enumerate(lines):
        body = line.rstrip('\r\n')
        match = _ENV_LINE.match(body)
        if not match or match[2] != key:
            continue
        parsed = split_env_value(match[3])
        # Keep the line's prefix and inline comment; replace only the value.
        lines[index] = match[1] + value + (parsed[1] if parsed else '') + line[len(body):]
        found = True
    if not found:
        if lines and not lines[-1].endswith(('\n', '\r')):
            lines[-1] += '\n'
        lines.append(key + '=' + value + '\n')
    write_text_atomic(path, bom + ''.join(lines))


def ensure_env(folder):
    path = ROOT / folder / '.env'
    if not path.exists():
        shutil.copyfile(path.with_name('.env.example'), path)
    return path


def lan_ip(explicit):
    if explicit:
        ipaddress.IPv4Address(explicit)
        return explicit
    # UDP connect selects the default route; it sends no packet.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            sock.connect(('8.8.8.8', 80))
            address = sock.getsockname()[0]
        except OSError as exc:
            raise RuntimeError('Cannot detect LAN IP. Retry with --ip YOUR_PC_IPV4.') from exc
    if address.startswith(('127.', '169.254.')):
        raise RuntimeError('No usable LAN address. Retry with --ip YOUR_PC_IPV4.')
    return address


def configure_network(ip):
    app_env = ensure_env('app')
    set_env(app_env, 'EXPO_PUBLIC_USE_API', 'true')
    set_env(app_env, 'EXPO_PUBLIC_API_URL', f'http://{ip}:8000')
    server_env = ensure_env('server')
    origins = read_env(server_env).get('CORS_ORIGINS', '').split(',')
    origins = list(dict.fromkeys(x.strip() for x in origins if x.strip()))
    for origin in ['http://localhost:8081', 'http://127.0.0.1:8081', f'http://{ip}:8081']:
        if origin not in origins:
            origins.append(origin)
    set_env(server_env, 'CORS_ORIGINS', ','.join(origins))
    print(f'API address: http://{ip}:8000')


def venv_python():
    return ROOT / 'server' / '.venv' / 'Scripts' / 'python.exe'


def run(args, cwd=ROOT):
    subprocess.run([str(a) for a in args], cwd=cwd, check=True)


def check_node():
    if not shutil.which('node') or not shutil.which('npm.cmd'):
        raise RuntimeError('Install Node.js (22.13 or newer) and open a new CMD window.')
    version = subprocess.check_output(['node', '--version'], text=True).strip()
    parts = tuple(int(x) for x in version.lstrip('v').split('.')[:2])
    if parts < (22, 13):
        raise RuntimeError('Node.js 22.13 or newer is required.')


def clipboard_key():
    # Capture stdout privately: never echo clipboard contents or include them in errors.
    result = subprocess.run(
        ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
         '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-Clipboard -Raw'],
        capture_output=True, encoding='utf-8', errors='replace', timeout=15,
    )
    if result.returncode:
        raise RuntimeError('Cannot read clipboard. Copy the API key as text and retry.')
    return normalize_key(result.stdout)


def normalize_key(value):
    value = value.strip().lstrip('\ufeff')
    if value.startswith('GEMINI_API_KEY='):
        value = value.split('=', 1)[1].strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1].strip()
    if not value:
        raise RuntimeError('API key input is empty.')
    if any(c.isspace() or not c.isascii() or not c.isprintable() for c in value):
        raise RuntimeError('Input contains spaces, line breaks, or non-ASCII characters. Copy the key only.')
    return value


def window_key():
    try:
        import tkinter as tk
        from tkinter import messagebox
        root = tk.Tk()
    except Exception as exc:
        raise RuntimeError('Cannot open key window. Install Python 3.12 with Tcl/Tk support.') from exc
    root.title('Gemini API 키 설정')
    root.geometry('560x230')
    result = []
    tk.Label(root, text='Gemini API 키를 복사한 후 아래 칸에 Ctrl+V로 붙여넣으세요.').pack(pady=15)
    entry = tk.Entry(root, show='*', width=65)
    entry.pack(padx=15, pady=8)
    show = tk.BooleanVar(value=False)
    tk.Checkbutton(root, text='입력 내용 보기 (화면 공유 중에는 사용하지 마세요)', variable=show,
                   command=lambda: entry.config(show='' if show.get() else '*')).pack()
    status = tk.StringVar(value='입력된 문자 수: 0')
    tk.Label(root, textvariable=status).pack()
    entry.bind('<KeyRelease>', lambda event: status.set(f'입력된 문자 수: {len(entry.get())}'))
    def save(event=None):
        try:
            value = normalize_key(entry.get())
        except RuntimeError:
            messagebox.showerror('입력 확인', '키가 비어 있거나 공백·줄바꿈·한글이 포함되어 있습니다. 키 값만 붙여넣으세요.', parent=root)
            return
        result.append(value)
        root.destroy()
    tk.Button(root, text='저장하고 계속', command=save).pack(pady=8)
    root.bind('<Return>', save)
    root.after(100, entry.focus_force)
    root.mainloop()
    if not result:
        raise RuntimeError('Key entry cancelled. No key was saved.')
    return result[0]


def setup(args):
    if sys.version_info[:2] != (3, 12):
        raise RuntimeError('Run with Python 3.12: py -3.12 scripts/team.py setup')
    check_node()
    ip = lan_ip(args.ip)
    python = venv_python()
    if python.exists():
        version = subprocess.check_output([str(python), '-c', 'import sys; print("%s.%s" % sys.version_info[:2])'], text=True).strip()
        if version != '3.12':
            raise RuntimeError('Existing server/.venv is not Python 3.12. Rename that folder and retry.')
    else:
        run([sys.executable, '-m', 'venv', ROOT / 'server' / '.venv'])
    path = ensure_env('server')
    values = read_env(path)
    if len(values.get('AMP_AUTH_JWT_SECRET', '')) < 32:
        set_env(path, 'AMP_AUTH_JWT_SECRET', secrets.token_hex(32))
        print('Login signing secret generated (not displayed).')
    if args.demo:
        set_env(path, 'CONSULTATION_MODE', 'demo')
    else:
        if args.key_window or args.key_clipboard or not values.get('GEMINI_API_KEY'):
            key = clipboard_key() if args.key_clipboard else window_key()
            # Quote and escape the dotenv value; never print it.
            encoded = "'" + key.replace('\\', '\\\\').replace("'", "\\'") + "'"
            set_env(path, 'GEMINI_API_KEY', encoded)
            print('API key saved. Provider validity will be checked when the app calls Gemini.')
        if not (ROOT / 'data/vector_db/precedents.sqlite3').is_file():
            raise RuntimeError('Missing precedent database. Restore data/vector_db/precedents.sqlite3.')
        set_env(path, 'CONSULTATION_MODE', 'rag')
    configure_network(ip)
    run([python, '-m', 'pip', 'install', '-r', ROOT / 'server' / 'requirements.txt'])
    run([os.environ.get('COMSPEC', 'cmd.exe'), '/d', '/c', 'npm.cmd ci'], ROOT / 'app')
    print('Setup complete. Run: py -3.12 scripts/team.py start')


def start(args):
    check_node()
    python = venv_python()
    if not python.is_file() or not (ROOT / 'app/node_modules/expo/package.json').is_file():
        raise RuntimeError('Run setup first.')
    path = ROOT / 'server/.env'
    if not path.is_file() or len(read_env(path).get('AMP_AUTH_JWT_SECRET', '')) < 32:
        raise RuntimeError('Run setup first to configure login.')
    with socket.socket() as probe:
        if probe.connect_ex(('127.0.0.1', 8000)) == 0:
            raise RuntimeError('Port 8000 is already in use. Stop the existing server and retry.')
    configure_network(lan_ip(args.ip))
    server = subprocess.Popen([str(python), '-m', 'uvicorn', 'app.main:app', '--host', '0.0.0.0', '--port', '8000'],
                              cwd=ROOT / 'server', creationflags=subprocess.CREATE_NEW_CONSOLE)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        deadline = time.monotonic() + 60
        while True:
            if server.poll() is not None:
                raise RuntimeError('Server exited. Check the server window.')
            try:
                with opener.open('http://127.0.0.1:8000/health', timeout=1) as response:
                    if response.status == 200:
                        break
            except OSError:
                pass
            if time.monotonic() > deadline:
                raise RuntimeError('Server startup timed out.')
            time.sleep(0.5)
        print('Server ready. Scan the Expo QR code, or press w for web.')
        print('Keep this window open. Ctrl+C stops Expo; the local server will also stop.')
        run([os.environ.get('COMSPEC', 'cmd.exe'), '/d', '/c', 'npm.cmd start -- --clear --port 8081'], ROOT / 'app')
    finally:
        if server.poll() is None:
            server.terminate()
            server.wait(timeout=10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['setup', 'start'])
    parser.add_argument('--ip', help='Override automatic detection with this PC IPv4 address')
    parser.add_argument('--demo', action='store_true', help='Setup demo mode without a Gemini key')
    parser.add_argument('--key-clipboard', action='store_true', help='Read the copied Gemini key from Windows clipboard during setup (never displayed)')
    parser.add_argument('--key-window', action='store_true', help='Open a paste-friendly API key window')
    args = parser.parse_args()
    if args.key_window and (args.action != 'setup' or args.demo or args.key_clipboard):
        parser.error('--key-window requires setup and cannot be combined with --demo or --key-clipboard.')
    if args.key_clipboard and (args.action != 'setup' or args.demo):
        parser.error('--key-clipboard is only supported with setup without --demo.')
    if os.name != 'nt':
        parser.error('This helper is for Windows.')
    try:
        (setup if args.action == 'setup' else start)(args)
    except KeyboardInterrupt:
        print('\nStopped.')
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        print(f'ERROR: {exc}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
