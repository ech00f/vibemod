#!/usr/bin/env python3
"""Container-only commands. Steam output never enters Docker logs or model context."""
import os
from pathlib import Path
import secrets
import signal
import stat
import subprocess
import sys
import time

from import_native import copy_native

HOME = Path("/home/vibemod")
RUNTIME = Path("/run/user/1000")


def checked_state():
    marker = HOME / ".vibemod-client-owned"
    if HOME.is_symlink() or HOME.stat().st_uid != 1000 or marker.is_symlink():
        raise RuntimeError("state ownership mismatch")
    if marker.read_text().strip() != "native-client-m0:v1":
        raise RuntimeError("state marker mismatch")
    print("state=owned uid=1000 marker=v1; account/session contents not inspected")


def identity():
    print(Path("/etc/os-release").read_text().strip())
    print(f"uid={os.getuid()} gid={os.getgid()}")
    subprocess.run(["getconf", "GNU_LIBC_VERSION"], check=True)
    subprocess.run(["dpkg-query", "-W", "-f=${binary:Package}=${Version}\n",
                    "libc6:amd64", "libc6:i386", "libgl1-mesa-dri:amd64", "libgl1-mesa-dri:i386",
                    "libegl1:amd64", "libegl1:i386", "libgbm1:amd64", "libgbm1:i386",
                    "xwayland", "weston", "openbox", "libnss3", "libvulkan1:amd64", "libvulkan1:i386"], check=True)
    for filename in ("steam-package.sha256", "steam-package.identity"):
        path = Path("/usr/local/share/vibemod") / filename
        if path.exists():
            print(f"{filename}={path.read_text().strip()}")
    subprocess.run(["file", "/usr/local/bin/gpu-probe64", "/usr/local/bin/gpu-probe32"], check=True)


def wait_for(process, socket):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("nested display process exited; inspect no-login probe output")
        if socket.exists() and stat.S_ISSOCK(socket.stat().st_mode):
            return
        time.sleep(0.1)
    raise RuntimeError("nested display socket deadline exceeded")


def stop(process):
    if process.poll() is None:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait(timeout=3)


def nested_display(steam=False):
    parent = Path("/run/vibemod-host/wayland-0")
    if not parent.is_socket():
        raise RuntimeError("single scoped parent Wayland socket is missing")
    if os.getuid() != 1000 or RUNTIME.stat().st_uid != 1000 or stat.S_IMODE(RUNTIME.stat().st_mode) != 0o700:
        raise RuntimeError("nested display needs uid 1000 and private mode-0700 runtime tmpfs")
    auth = RUNTIME / "Xauthority"
    descriptor = os.open(auth, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(descriptor)
    # Cookie stays inside this process, xauth stdin, and the private tmpfs file.
    subprocess.run(["xauth", "-f", str(auth)],
                   input=f"add :77 MIT-MAGIC-COOKIE-1 {secrets.token_hex(16)}\n",
                   text=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    environment = dict(os.environ, WAYLAND_DISPLAY="vibemod-wayland", DISPLAY=":77", XAUTHORITY=str(auth))
    processes = []
    weston_log = RUNTIME / "weston.log"
    xwayland_log = RUNTIME / "xwayland.log"
    try:
        weston = subprocess.Popen([
            "weston", "--backend=wayland-backend.so", "--renderer=gl", "--shell=kiosk-shell.so", "--no-config",
            "--socket=vibemod-wayland", "--width=960", "--height=540", "--idle-time=0",
            "--display=/run/vibemod-host/wayland-0", f"--log={weston_log}",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        processes.append(weston)
        wait_for(weston, RUNTIME / "vibemod-wayland")
        with xwayland_log.open("w") as log:
            xwayland = subprocess.Popen([
                "Xwayland", ":77", "-nolisten", "tcp", "-auth", str(auth),
                "-geometry", "960x540", "-noreset", "-iglx",
            ], env=environment, stdout=log, stderr=log, start_new_session=True)
        processes.append(xwayland)
        wait_for(xwayland, Path("/tmp/.X11-unix/X77"))
        deadline = time.monotonic() + 10
        while True:
            ready = subprocess.run(["xdpyinfo"], env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if ready.returncode == 0:
                break
            if time.monotonic() >= deadline:
                raise RuntimeError("scoped Xauthority authentication failed")
            time.sleep(0.1)
        print("nested_display=Wayland-parent -> private Weston -> private rootful Xwayland :77", flush=True)
        print(f"xauthority_mode={stat.S_IMODE(auth.stat().st_mode):04o} tcp_listen=false host_x11_mount=false", flush=True)
        if not steam:
            result = subprocess.run(["glxinfo", "-B"], env=environment, check=True, capture_output=True, text=True, timeout=20)
            print(result.stdout, flush=True)
            lower = result.stdout.lower()
            if "direct rendering: yes" not in lower or "opengl renderer string:" not in lower or any(
                word in lower for word in ("llvmpipe", "softpipe", "swrast", "lavapipe", "software rasterizer")
            ):
                raise RuntimeError("nested GLX did not demonstrate direct hardware rendering")
            print("display_prerequisite=passed game_client=not_started frame_capture=not_tested", flush=True)
            return
        checked_state()
        if not Path("/usr/bin/steam").exists():
            raise RuntimeError("image has no official Steam launcher; build --with-steam first")
        window_manager = subprocess.Popen(["openbox", "--sm-disable"], env=environment,
                                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        processes.append(window_manager)
        print("Owner UI is opening. Enter login and Steam Guard only in that Steam window. Close Steam to stop.", flush=True)
        # No login argv, app launch, gameplay input, session reads, or captured Steam output.
        application = subprocess.Popen(["dbus-run-session", "--", "/usr/bin/steam"], env=environment,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        processes.append(application)
        code = application.wait()
        if code:
            raise RuntimeError(f"Steam UI exited {code}; bootstrap remains unverified (no session logs collected)")
    except BaseException:
        if not steam:
            for log in (weston_log, xwayland_log):
                if log.exists():
                    print(f"{log.name} (no-login display diagnostic):", file=sys.stderr)
                    print(log.read_text()[-12000:], file=sys.stderr)
        raise
    finally:
        for process in reversed(processes):
            stop(process)
        # Both files are fixed, private tmpfs paths created by this invocation.
        for path in (auth, weston_log, xwayland_log):
            if path.parent != RUNTIME or path.is_symlink():
                raise RuntimeError("unsafe nested display cleanup path")
            path.unlink(missing_ok=True)


def runtime_evidence():
    for filename in ("memory.max", "memory.swap.max", "memory.peak", "memory.events", "pids.max", "pids.peak", "cpu.max"):
        path = Path("/sys/fs/cgroup") / filename
        if path.is_file():
            value = " ".join(path.read_text().split())
            print(f"cgroup_{filename}={value}", flush=True)
    for line in Path("/proc/self/status").read_text().splitlines():
        if line.split(":", 1)[0] in {"Uid", "Gid", "CapEff", "NoNewPrivs"}:
            print(f"process_{line}", flush=True)


def main():
    if os.getuid() != 1000 or os.getgid() != 1000:
        raise RuntimeError("all runtime commands require nonroot uid/gid 1000")
    command = sys.argv[1] if len(sys.argv) == 2 else ""
    if command == "identity":
        identity()
    elif command == "state-init":
        checked_state()
    elif command == "gpu-probe":
        for bits in (64, 32):
            subprocess.run([f"/usr/local/bin/gpu-probe{bits}"], check=True, timeout=20)
    elif command == "display-probe":
        nested_display()
    elif command in ("steam-bootstrap", "steam-local"):
        nested_display(steam=True)
    elif command == "import-native":
        checked_state()
        copy_native(Path("/import/app4000"), HOME)
    else:
        raise RuntimeError("unknown container command")


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    try:
        try:
            main()
        finally:
            runtime_evidence()
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError, KeyboardInterrupt) as error:
        print(f"client_prepare_error={error}", file=sys.stderr)
        sys.exit(1)
