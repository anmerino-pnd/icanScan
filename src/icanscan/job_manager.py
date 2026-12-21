import time
import uuid
import logging
import threading
from collections import OrderedDict
from typing import Any, Callable, Dict, Optional

logger = logging.getLogger(__name__)


class JobCancelledError(Exception):
    """Raised internally when a running heavy job is cancelled by the user."""


class HeavyJobConflictError(Exception):
    """Raised when attempting to launch a heavy job while HEAVY_LOCK is already held."""

    def __init__(self, active_job: Optional[Dict[str, Any]]):
        self.active_job = active_job
        title = (active_job or {}).get("title") or "otra operación pesada"
        super().__init__(f"Ya hay una tarea pesada en ejecución: {title}")


class JobRecord:
    """Thread-safe live state, smoothed ETA estimator, and cancellation handle for an async local job."""

    def __init__(
        self,
        job_id: str,
        kind: str,
        tab: str,
        title: str,
        can_cancel: bool = True,
        initial_detail: str = "",
        sub_tab: Optional[str] = None,
    ):
        self.job_id = job_id
        self.kind = kind
        self.tab = tab
        self.sub_tab = sub_tab
        self.title = title
        self.status = "running"  # running | completed | cancelled | error
        self.percent = 0.0
        self.current = 0
        self.total = 0
        self.detail = initial_detail
        self.can_cancel = can_cancel
        self.result: Any = None
        self.error: Optional[str] = None
        self.started_at = time.time()
        self.finished_at: Optional[float] = None
        # ETA rate tracking (Exponential Moving Average blended with cumulative velocity)
        self._first_prog_at: Optional[float] = None
        self._first_prog_pct: float = 0.0
        self._last_prog_at: Optional[float] = None
        self._last_prog_pct: float = 0.0
        self._ema_pct_per_sec: Optional[float] = None
        self._cancel_event = threading.Event()
        self._lock = threading.Lock()

    def request_cancel(self) -> None:
        if self.can_cancel:
            self._cancel_event.set()

    def is_cancelled(self) -> bool:
        return self._cancel_event.is_set()

    def check_cancelled(self) -> None:
        if self._cancel_event.is_set():
            raise JobCancelledError("Operación cancelada por el usuario.")

    def update(
        self,
        percent: Optional[float] = None,
        current: Optional[int] = None,
        total: Optional[int] = None,
        detail: Optional[str] = None,
        check_cancel: bool = True,
    ) -> None:
        if check_cancel:
            self.check_cancelled()
        now = time.time()
        with self._lock:
            if current is not None:
                self.current = int(current)
            if total is not None:
                self.total = int(total)
            if percent is not None:
                new_pct = round(max(0.0, min(100.0, float(percent))), 1)
            elif self.total > 0:
                new_pct = round(max(0.0, min(99.5, (self.current / self.total) * 100.0)), 1)
            else:
                new_pct = self.percent

            if new_pct > self.percent:
                if self._first_prog_at is None and new_pct >= 1.5:
                    self._first_prog_at = now
                    self._first_prog_pct = new_pct
                if self._last_prog_at is not None:
                    dt = now - self._last_prog_at
                    dp = new_pct - self._last_prog_pct
                    if dt >= 0.15 and dp > 0:
                        inst_rate = dp / dt
                        if self._ema_pct_per_sec is None:
                            self._ema_pct_per_sec = inst_rate
                        else:
                            self._ema_pct_per_sec = 0.35 * inst_rate + 0.65 * self._ema_pct_per_sec
                self._last_prog_at = now
                self._last_prog_pct = new_pct

            self.percent = new_pct
            if detail is not None:
                self.detail = detail

    def _compute_eta_sec_locked(self, now: float) -> Optional[float]:
        if self.status != "running" or self.percent < 2.5 or self.percent >= 99.8:
            return None
        elapsed = now - self.started_at
        if elapsed < 1.0:
            return None

        overall_rate = self.percent / max(0.2, elapsed)
        rates = [overall_rate]

        if self._first_prog_at is not None:
            dt_since_first = now - self._first_prog_at
            dp_since_first = self.percent - self._first_prog_pct
            if dt_since_first >= 0.6 and dp_since_first >= 1.5:
                rates.append(dp_since_first / dt_since_first)

        if self._ema_pct_per_sec is not None and self._ema_pct_per_sec > 0.02:
            rates.append(self._ema_pct_per_sec)

        blended_rate = sum(rates) / len(rates)
        if blended_rate <= 0.01:
            return None
        rem_sec = (100.0 - self.percent) / blended_rate
        return round(max(1.0, min(7200.0, rem_sec)), 1)

    def to_dict(self, include_result: bool = True) -> Dict[str, Any]:
        now = time.time()
        with self._lock:
            elapsed = round((self.finished_at or now) - self.started_at, 1)
            eta_sec = self._compute_eta_sec_locked(now)
            data = {
                "job_id": self.job_id,
                "kind": self.kind,
                "tab": self.tab,
                "sub_tab": self.sub_tab,
                "title": self.title,
                "status": self.status,
                "percent": self.percent,
                "current": self.current,
                "total": self.total,
                "detail": self.detail,
                "can_cancel": self.can_cancel,
                "cancel_requested": self._cancel_event.is_set(),
                "error": self.error,
                "started_at": self.started_at,
                "finished_at": self.finished_at,
                "elapsed_sec": elapsed,
                "eta_sec": eta_sec,
            }
            if include_result and self.status == "completed":
                data["result"] = self.result
            return data


class JobManager:
    """
    Local asynchronous task orchestrator with a single-slot heavy-task semaphore (HEAVY_LOCK = 1)
    to protect CPU/RAM on the user's machine while keeping lightweight UI endpoints responsive.
    """

    MAX_HISTORY = 32

    def __init__(self) -> None:
        self._heavy_sem = threading.Semaphore(1)
        self._lock = threading.Lock()
        self._jobs: "OrderedDict[str, JobRecord]" = OrderedDict()
        self._active_job_id: Optional[str] = None

    def get_active_job(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            if not self._active_job_id:
                return None
            job = self._jobs.get(self._active_job_id)
            return job.to_dict(include_result=False) if job and job.status == "running" else None

    def get_job(self, job_id: str, include_result: bool = True) -> Optional[Dict[str, Any]]:
        with self._lock:
            job = self._jobs.get(job_id)
        return job.to_dict(include_result=include_result) if job else None

    def cancel_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            job = self._jobs.get(job_id)
        if not job:
            return None
        job.request_cancel()
        return job.to_dict(include_result=False)

    def start_heavy_job(
        self,
        kind: str,
        tab: str,
        title: str,
        worker_fn: Callable[[JobRecord], Any],
        can_cancel: bool = True,
        initial_detail: str = "",
        sub_tab: Optional[str] = None,
    ) -> Dict[str, Any]:
        if not self._heavy_sem.acquire(blocking=False):
            raise HeavyJobConflictError(self.get_active_job())

        job_id = uuid.uuid4().hex[:10]
        job = JobRecord(
            job_id=job_id,
            kind=kind,
            tab=tab,
            title=title,
            can_cancel=can_cancel,
            initial_detail=initial_detail,
            sub_tab=sub_tab,
        )

        with self._lock:
            self._jobs[job_id] = job
            self._active_job_id = job_id
            while len(self._jobs) > self.MAX_HISTORY:
                oldest_id, oldest_job = next(iter(self._jobs.items()))
                if oldest_job.status == "running":
                    break
                self._jobs.pop(oldest_id, None)

        def _runner() -> None:
            try:
                res = worker_fn(job)
                job.check_cancelled()
                with job._lock:
                    job.result = res
                    job.percent = 100.0
                    job.status = "completed"
                    job.finished_at = time.time()
            except JobCancelledError:
                logger.info(f"Heavy job {job_id} ({kind}) cancelled cleanly by user.")
                with job._lock:
                    job.status = "cancelled"
                    job.detail = "Cancelado"
                    job.finished_at = time.time()
            except Exception as ex:
                logger.error(f"Heavy job {job_id} ({kind}) failed: {ex}", exc_info=True)
                with job._lock:
                    job.status = "error"
                    job.error = str(ex)
                    job.finished_at = time.time()
            finally:
                with self._lock:
                    if self._active_job_id == job_id:
                        self._active_job_id = None
                self._heavy_sem.release()

        t = threading.Thread(target=_runner, name=f"icanscan-job-{job_id}", daemon=True)
        t.start()
        return job.to_dict(include_result=False)


JOB_MANAGER = JobManager()
