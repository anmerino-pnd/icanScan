"""
Centralized filesystem paths for iCanScan Studio runtime caches and logs.
Eliminates duplicate get_app_data_dir() definitions across backend modules.
"""
import os


def get_app_data_dir() -> str:
    app_data = os.getenv("LOCALAPPDATA")
    if app_data:
        return os.path.join(app_data, "iCanScan")
    return os.path.join(os.path.expanduser("~"), ".icanscan")


def get_scans_cache_dir() -> str:
    d = os.path.join(get_app_data_dir(), "scans_cache")
    os.makedirs(d, exist_ok=True)
    return d


def get_tools_cache_dir() -> str:
    d = os.path.join(get_scans_cache_dir(), "tools")
    os.makedirs(d, exist_ok=True)
    return d


def get_compress_cache_dir() -> str:
    d = os.path.join(get_app_data_dir(), "compress_cache")
    os.makedirs(d, exist_ok=True)
    return d


def get_diff_cache_dir() -> str:
    d = os.path.join(get_scans_cache_dir(), "diff")
    os.makedirs(d, exist_ok=True)
    return d


def get_logs_dir() -> str:
    d = os.path.join(get_app_data_dir(), "logs")
    os.makedirs(d, exist_ok=True)
    return d
