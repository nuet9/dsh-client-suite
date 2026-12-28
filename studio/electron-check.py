import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def main():
    executable, *args = sys.argv[1:]
    here = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix='studio-check-', dir=os.environ['TEMP'], ignore_cleanup_errors=True) as directory:
        temp = Path(directory)
        receipt = temp / 'exit-code'
        stdout_path, stderr_path = temp / 'stdout', temp / 'stderr'
        env = dict(os.environ, ELECTRON_RUN_AS_NODE='1', STUDIO_ELECTRON_CHECK_RECEIPT=str(receipt))
        command = [executable, '--require', str(here / 'electron-check.cjs'), *args]
        with stdout_path.open('xb') as out, stderr_path.open('xb') as err:
            child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                                     env=env, creationflags=subprocess.CREATE_NO_WINDOW)
            try:
                deadline = time.monotonic() + 80
                while child.poll() is None and not receipt.is_file():
                    if time.monotonic() >= deadline:
                        raise TimeoutError('Electron diagnostic did not report completion')
                    time.sleep(0.08)
                if child.poll() is None:
                    reported = int(receipt.read_text(encoding='ascii'))
                    try:
                        status = child.wait(timeout=1)
                    except subprocess.TimeoutExpired:
                        # Node has already run its exit handlers. Only its own child handle is closed.
                        status = reported
                else:
                    status = child.returncode
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait(timeout=5)
        for target, path in [(sys.stdout, stdout_path), (sys.stderr, stderr_path)]:
            if path.stat().st_size > 32 * 1024 * 1024:
                raise ValueError('Electron diagnostic output exceeds 32 MiB')
            target.buffer.write(path.read_bytes())
            target.buffer.flush()
        return status


if __name__ == '__main__':
    raise SystemExit(main())
