"""Window Graphics Capture frames normalized to a target client rectangle."""

from __future__ import annotations

from threading import Event, Lock
from time import monotonic
from typing import Protocol

from PIL import Image


class WindowCaptureError(RuntimeError):
    """Raised when the WGC session cannot provide a verified client frame."""


class _WindowInfo(Protocol):
    hwnd: int
    width: int
    height: int


class WgcWindowCapture:
    """One rate-limited WGC session, recreated only when its HWND changes."""

    def __init__(self, *, minimum_update_interval_ms: int = 100) -> None:
        if isinstance(minimum_update_interval_ms, bool) or minimum_update_interval_ms <= 0:
            raise ValueError("minimum_update_interval_ms must be positive")
        self._interval = minimum_update_interval_ms
        self._hwnd: int | None = None
        self._control = None
        self._frame: Image.Image | None = None
        self._failure: BaseException | None = None
        self._last_copy_at = 0.0
        self._ready = Event()
        self._lock = Lock()

    def capture_client(self, info: _WindowInfo, *, crop_left: int, crop_top: int) -> Image.Image:
        self._ensure_session(info.hwnd)
        if not self._ready.wait(2):
            raise WindowCaptureError("WGC did not deliver a frame within 2 seconds")
        with self._lock:
            if self._failure is not None:
                raise WindowCaptureError(f"WGC capture failed: {self._failure}") from self._failure
            if self._frame is None:
                raise WindowCaptureError("WGC session ended before delivering a frame")
            frame = self._frame
        box = (crop_left, crop_top, crop_left + info.width, crop_top + info.height)
        if crop_left < 0 or crop_top < 0 or box[2] > frame.width or box[3] > frame.height:
            raise WindowCaptureError(
                f"WGC frame {frame.size!r} cannot contain client crop {box!r}"
            )
        return frame.crop(box)

    def close(self) -> None:
        control, self._control = self._control, None
        self._hwnd = None
        if control is not None:
            control.stop()

    def _ensure_session(self, hwnd: int) -> None:
        if hwnd == self._hwnd:
            return
        self.close()
        self._ready.clear()
        self._failure = None
        self._frame = None
        self._last_copy_at = 0.0
        try:
            from windows_capture import Frame, InternalCaptureControl, WindowsCapture

            capture = WindowsCapture(
                cursor_capture=False,
                window_hwnd=hwnd,
            )

            @capture.event
            def on_frame_arrived(frame: Frame, _control: InternalCaptureControl) -> None:
                # The native mapped buffer expires after this callback, so retain an RGB copy.
                now = monotonic()
                if now - self._last_copy_at < self._interval / 1000:
                    return
                image = Image.frombytes("RGB", (frame.width, frame.height), frame.frame_buffer.tobytes(), "raw", "BGRX")
                image.info["capture_frame_time"] = frame.timespan
                with self._lock:
                    self._frame = image
                    self._last_copy_at = now
                self._ready.set()

            @capture.event
            def on_closed() -> None:
                self._ready.set()

            self._control = capture.start_free_threaded()
            self._hwnd = hwnd
        except Exception as error:
            self._failure = error
            self._ready.set()
            raise WindowCaptureError(f"cannot start WGC for hwnd {hwnd}: {error}") from error


__all__ = ("WgcWindowCapture", "WindowCaptureError")
