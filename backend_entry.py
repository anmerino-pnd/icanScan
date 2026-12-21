"""
Standalone entry point for the iCanScan FastAPI backend.

This is the script frozen by PyInstaller (see icanscan_backend.spec) and spawned by Electron:

    icanscan-backend.exe --host 127.0.0.1 --port 8000 --parent-pid <electron pid>

Responsibilities:
- Never crash because stdout/stderr are missing (windowed/GUI launches).
- Mirror logs to %LOCALAPPDATA%\\iCanScan\\logs\\backend.log (best effort, never fatal).
- Exit automatically when the parent Electron process dies, so no orphan keeps the port busy.
"""
import os
import sys
import threading


def _parse_args(argv):
    opts = {"host": "127.0.0.1", "port": 8000, "parent_pid": None}
    for i, arg in enumerate(argv):
        nxt = argv[i + 1] if i + 1 < len(argv) else None
        if nxt is None:
            continue
        if arg == "--host":
            opts["host"] = nxt
        elif arg == "--port":
            try:
                opts["port"] = int(nxt)
            except ValueError:
                pass
        elif arg == "--parent-pid":
            try:
                opts["parent_pid"] = int(nxt)
            except ValueError:
                pass
    return opts


def _ensure_stdio():
    """PyInstaller windowed builds set sys.stdout/stderr to None; uvicorn calls .isatty() on them."""
    devnull = None
    for name in ("stdout", "stderr"):
        if getattr(sys, name) is None:
            if devnull is None:
                devnull = open(os.devnull, "w", encoding="utf-8")
            setattr(sys, name, devnull)


def _log_dir():
    try:
        from icanscan.paths import get_logs_dir
        return get_logs_dir()
    except Exception:
        base = os.getenv("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), ".icanscan")
        return os.path.join(base, "iCanScan", "logs")


def _setup_file_logging():
    import logging
    try:
        d = _log_dir()
        os.makedirs(d, exist_ok=True)
        handler = logging.FileHandler(os.path.join(d, "backend.log"), mode="w", encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        logging.getLogger().addHandler(handler)
    except Exception:
        pass  # logging must never prevent the server from starting


def _watch_parent(pid):
    """Terminate this process as soon as the parent (Electron) exits."""
    if not pid:
        return

    def _wait_windows():
        import ctypes
        SYNCHRONIZE = 0x00100000
        INFINITE = 0xFFFFFFFF
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(SYNCHRONIZE, False, pid)
        if not handle:
            return  # cannot watch (already gone or no access); fall through, Electron will kill us
        kernel32.WaitForSingleObject(handle, INFINITE)
        os._exit(0)

    def _wait_posix():
        import time
        while True:
            try:
                os.kill(pid, 0)
            except OSError:
                os._exit(0)
            time.sleep(2)

    target = _wait_windows if os.name == "nt" else _wait_posix
    threading.Thread(target=target, name="parent-watchdog", daemon=True).start()


def main():
    import multiprocessing
    multiprocessing.freeze_support()

    _ensure_stdio()
    opts = _parse_args(sys.argv[1:])
    _setup_file_logging()
    _watch_parent(opts["parent_pid"])

    import uvicorn
    from icanscan.main import app

    print(f"[Backend Entry] Starting iCanScan FastAPI server on {opts['host']}:{opts['port']}", flush=True)
    # Pass the app object (not an import string) so it works when frozen.
    uvicorn.run(app, host=opts["host"], port=opts["port"], log_level="info", access_log=False)


if __name__ == "__main__":
    main()
