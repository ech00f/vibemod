#!/usr/bin/env python3
"""Explicit, local-Docker-only native client preparation. Never reads host Steam state."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import signal
import stat
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
from import_native import inspect_source

ROOT = Path(__file__).resolve().parent
DOCKER = ["docker", "--host", "unix:///var/run/docker.sock"]
DOCKER_ROOT = Path("/mnt/storage/docker-data")
IMAGE = "vibemod-client:m0"
VOLUME = "vibemod-client-m0-state"
SCOPE = "native-client-m0"
LABELS = {"io.vibemod.managed": "true", "io.vibemod.scope": SCOPE}
NAMES = {"probe": "vibemod-client-m0-probe", "state": "vibemod-client-m0-runtime"}


class GuardError(RuntimeError):
    pass


def docker(arguments, *, capture=True, timeout=30, check=True):
    environment = {key: value for key, value in os.environ.items()
                   if not key.startswith(("DOCKER_", "BUILDKIT_", "BUILDX_"))}
    environment["PYTHONDONTWRITEBYTECODE"] = "1"
    # Never load personal contexts, registry credentials, or selected builders.
    with tempfile.TemporaryDirectory(prefix="vibemod-client-docker-") as configuration:
        config = Path(configuration) / "config.json"
        config.write_text("{}\n")
        config.chmod(0o600)
        environment["DOCKER_CONFIG"] = configuration
        result = subprocess.run(DOCKER + ["--config", configuration] + list(arguments),
                                env=environment, text=True,
                                stdout=subprocess.PIPE if capture else None,
                                stderr=subprocess.PIPE if capture else None, timeout=timeout)
    if check and result.returncode:
        raise GuardError(f"Docker operation failed ({result.returncode}): {(result.stderr or '')[-3000:]}")
    return result


def inspected(kind, name):
    result = docker([kind, "inspect", name], check=False)
    if result.returncode:
        if "no such" in result.stderr.lower():
            return None
        raise GuardError(f"Cannot inspect {kind}: {result.stderr[-1000:]}")
    value = json.loads(result.stdout)
    if len(value) != 1:
        raise GuardError("ambiguous Docker identity")
    return value[0]


def owned(labels):
    return isinstance(labels, dict) and all(labels.get(key) == value for key, value in LABELS.items())


def checked_daemon():
    info = json.loads(docker(["info", "--format", "{{json .}}"] ).stdout)
    root = Path(info["DockerRootDir"])
    if root != DOCKER_ROOT or root.resolve() != DOCKER_ROOT:
        raise GuardError(f"DockerRoot must be exactly {DOCKER_ROOT}; refusing other storage")
    if info.get("OSType") != "linux" or info.get("Architecture") not in ("x86_64", "amd64"):
        raise GuardError("this M0 recipe requires the local Linux AMD64 daemon")
    return info


def checked_image(*, steam=False):
    image = inspected("image", IMAGE)
    if not image or not owned(image.get("Config", {}).get("Labels")):
        raise GuardError("owned client image missing; run explicit bootstrap build first")
    if image["Config"].get("User") != "1000:1000":
        raise GuardError("client image does not have the expected nonroot identity")
    if image["Config"]["Labels"].get("io.vibemod.recipe.sha256") != recipe_hash():
        raise GuardError("client image recipe differs from checked source; rebuild before running")
    if steam and image["Config"]["Labels"].get("io.vibemod.steam-launcher") != "true":
        raise GuardError("official Steam launcher is missing; build --with-steam")
    return image


def checked_volume(volume):
    expected = DOCKER_ROOT / "volumes" / VOLUME / "_data"
    if not volume or volume.get("Name") != VOLUME or not owned(volume.get("Labels")):
        raise GuardError("state volume is absent or has foreign ownership labels")
    if volume.get("Driver") != "local" or volume.get("Options") not in (None, {}):
        raise GuardError("state volume must be a plain local Docker volume without bind options")
    path = Path(volume.get("Mountpoint", ""))
    # Docker owns this path. Never traverse volume contents from the host.
    if path != expected:
        raise GuardError("state volume mountpoint is not the fixed external DockerRoot path")
    return volume


def parent_socket(value):
    path = Path(value)
    expected_parent = Path("/run/user/1000")
    if not path.is_absolute() or path.parent != expected_parent or path.resolve() != path or "," in str(path):
        raise GuardError("parent Wayland socket must be a canonical single socket under /run/user/1000")
    info = path.stat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != 1000 or os.getuid() != 1000:
        raise GuardError("Wayland parent must be a socket owned by this uid-1000 desktop")
    return path


def checked_device():
    path = Path("/dev/dri/renderD128")
    info = path.stat()
    if not stat.S_ISCHR(info.st_mode) or os.major(info.st_rdev) != 226 or os.minor(info.st_rdev) != 128:
        raise GuardError("expected renderD128 DRM character device is missing")
    return info


def active_game_guard():
    lines = docker(["ps", "--format", "{{.Names}}"] ).stdout.splitlines()
    if any(name.startswith(("vibemod-srcds", "vibemod-client-")) for name in lines):
        raise GuardError("another VibeMod game/preparation container is active; release it first (nothing was stopped)")


def launch_arguments(command, token, *, image_id, wayland=None, source=None, state=False):
    if command not in {"identity", "state-init", "gpu-probe", "display-probe", "import-native", "steam-bootstrap", "steam-local"}:
        raise GuardError("unknown container command")
    if state != (command in {"state-init", "import-native", "steam-bootstrap", "steam-local"}):
        raise GuardError("unexpected state-volume grant")
    display = command in {"display-probe", "steam-bootstrap", "steam-local"}
    if display != (wayland is not None) or (source is not None) != (command == "import-native"):
        raise GuardError("unexpected display or source grant")
    steam = command in {"steam-bootstrap", "steam-local"}
    memory = "1536m" if steam else ("512m" if command in {"display-probe", "import-native"} else "256m")
    name = NAMES["state" if state else "probe"]
    arguments = ["run", "--rm", "--pull=never", "--name", name,
                 "--label", "io.vibemod.managed=true", "--label", f"io.vibemod.scope={SCOPE}",
                 "--label", f"io.vibemod.invocation={token}", "--label", "io.vibemod.runtime-role=client-preparation",
                 "--network", "bridge" if command == "steam-bootstrap" else "none",
                 "--user", "1000:1000", "--read-only", "--cap-drop", "ALL",
                 "--security-opt", "no-new-privileges", "--cpus", "1" if steam else "0.5",
                 "--memory", memory, "--memory-swap", memory, "--pids-limit", "256" if steam else "64",
                 "--shm-size", "128m" if steam else "32m", "--ulimit", "core=0:0",
                 "--tmpfs", "/tmp:rw,nosuid,nodev,size=134217728,mode=1777",
                 "--tmpfs", "/run/user/1000:rw,nosuid,nodev,noexec,size=33554432,mode=0700,uid=1000,gid=1000"]
    if steam:
        arguments += ["--log-driver", "none"]
    else:
        arguments += ["--log-driver", "local", "--log-opt", "max-size=1m", "--log-opt", "max-file=1",
                      "--log-opt", "compress=false"]
    if command in {"gpu-probe", "display-probe", "steam-bootstrap", "steam-local"}:
        info = checked_device()
        arguments += ["--device", "/dev/dri/renderD128:/dev/dri/renderD128:rw", "--group-add", str(info.st_gid)]
    if state:
        arguments += ["--mount", f"type=volume,source={VOLUME},target=/home/vibemod"]
    if display:
        arguments += ["--mount", f"type=bind,source={wayland},target=/run/vibemod-host/wayland-0,readonly"]
    if source is not None:
        arguments += ["--mount", f"type=bind,source={source},target=/import/app4000,readonly"]
    return arguments + [image_id, command]


def run_container(command, *, wayland=None, source=None, state=False, interactive=False):
    image = checked_image(steam=command.startswith("steam-"))
    if state:
        checked_volume(inspected("volume", VOLUME))
    if command.startswith("steam-"):
        active_game_guard()
    name = NAMES["state" if state else "probe"]
    if inspected("container", name):
        raise GuardError(f"container name {name} already exists; inspect its ownership before manual cleanup")
    token = secrets.token_hex(16)
    arguments = launch_arguments(command, token, image_id=image["Id"], wayland=wayland, source=source, state=state)
    print("local_command=" + " ".join(DOCKER + arguments), flush=True)
    timeout = 4 * 3600 if interactive else (3600 if source else 90)
    try:
        result = docker(arguments, capture=not interactive, timeout=timeout, check=False)
        if not interactive:
            if len(result.stdout) + len(result.stderr) > 65536:
                raise GuardError("probe output exceeded the 64 KiB budget")
            print(result.stdout, end="", flush=True)
            if result.stderr:
                print(result.stderr, end="", file=sys.stderr, flush=True)
        if result.returncode:
            raise GuardError(f"owned preparation command exited {result.returncode}; client readiness remains unverified")
    finally:
        remaining = inspected("container", name)
        if remaining:
            labels = remaining.get("Config", {}).get("Labels", {})
            if not owned(labels) or labels.get("io.vibemod.invocation") != token:
                raise GuardError("container identity changed; refusing cleanup")
            # Remove exactly the inspected ID, never an unverified caller-supplied name.
            docker(["container", "rm", "--force", remaining["Id"]])


def recipe_hash():
    digest = hashlib.sha256()
    for name in ("Dockerfile", "gpu-probe.c", "entrypoint.py", "import_native.py"):
        digest.update(name.encode() + b"\0" + (ROOT / name).read_bytes())
    return digest.hexdigest()


def build(args):
    if not args.allow_bootstrap_egress:
        raise GuardError("build downloads Ubuntu dependencies; pass --allow-bootstrap-egress explicitly")
    previous = inspected("image", IMAGE)
    if previous and not owned(previous.get("Config", {}).get("Labels")):
        raise GuardError("refusing to replace a foreign image at the owned tag")
    target = "steam-bootstrap" if args.with_steam else "prerequisites"
    disk = os.statvfs(DOCKER_ROOT)
    if disk.f_bavail * disk.f_frsize < 4 * 1024**3:
        raise GuardError("dependency build needs at least 4 GiB free on external Docker storage")
    memory = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
    if int(memory["MemAvailable"].split()[0]) < 1024**2:
        raise GuardError("dependency build needs at least 1 GiB currently available host RAM")
    digest = recipe_hash()
    docker(["build", "--builder", "default", "--platform", "linux/amd64", "--network", "default", "--progress", "plain",
            "--resource", "memory=512m", "--resource", "memory-swap=512m",
            "--resource", "cpu-quota=50000", "--resource", "cpu-period=100000",
            "--ulimit", "nproc=128:128", "--shm-size", "32m",
            "--target", target, "--label", f"io.vibemod.recipe.sha256={digest}",
            "--tag", IMAGE, str(ROOT)], capture=False, timeout=1800)
    if recipe_hash() != digest:
        raise GuardError("source recipe changed during build; image was not accepted")
    image = checked_image(steam=args.with_steam)
    print(f"built_image_id={image['Id']} recipe_sha256={digest}")


def initialize():
    checked_image()
    volume = inspected("volume", VOLUME)
    if volume:
        checked_volume(volume)
    else:
        docker(["volume", "create", "--driver", "local", "--label", "io.vibemod.managed=true",
                "--label", f"io.vibemod.scope={SCOPE}", VOLUME])
        checked_volume(inspected("volume", VOLUME))
    run_container("state-init", state=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("plan", help="show manual boundary without Docker or Steam reads")
    builder = commands.add_parser("build", help="explicit dependency/optional official launcher bootstrap build")
    builder.add_argument("--allow-bootstrap-egress", action="store_true")
    builder.add_argument("--with-steam", action="store_true")
    for name in ("status", "identity", "init", "gpu-probe"):
        commands.add_parser(name)
    display = commands.add_parser("display-probe")
    display.add_argument("--parent-wayland", required=True)
    importer = commands.add_parser("import-native")
    importer.add_argument("--source", required=True)
    for name in ("steam-bootstrap", "steam-local"):
        owner = commands.add_parser(name)
        owner.add_argument("--parent-wayland", required=True)
        owner.add_argument("--allow-bootstrap-egress", action="store_true")
    args = parser.parse_args()
    if args.command == "plan":
        print("1. Explicit dependency/Valve-launcher bootstrap image build (network enabled only by flag).")
        print("2. No-login render-node and nested-display prerequisite probes; initialize one owned external volume.")
        print("3. Optional strict-local native content-only import; Windows-only files are rejected.")
        print("4. Owner runs owner-login.sh; sign-in/Guard only in isolated Steam UI, then installs native app4000.")
        print("No account/session inspection, host Steam launch, game launch, gameplay, or client-readiness claim.")
        return
    checked_daemon()
    if args.command == "build":
        build(args)
    elif args.command == "status":
        image, volume = inspected("image", IMAGE), inspected("volume", VOLUME)
        if image:
            checked_image()
        if volume:
            checked_volume(volume)
        print(json.dumps({"image_id": image["Id"] if image else None,
                          "repo_digests": image.get("RepoDigests", []) if image else [],
                          "image_labels": image["Config"].get("Labels") if image else {},
                          "volume": volume["Name"] if volume else None,
                          "docker_root": str(DOCKER_ROOT), "client_readiness": "unverified"}, indent=2))
    elif args.command == "init":
        initialize()
    elif args.command in {"identity", "gpu-probe"}:
        run_container(args.command)
    elif args.command == "display-probe":
        run_container(args.command, wayland=parent_socket(args.parent_wayland))
    elif args.command == "import-native":
        source = Path(args.source)
        if "," in str(source):
            raise GuardError("commas are not permitted in Docker source paths")
        files, total, candidates = inspect_source(source)
        print(f"source_content_files={len(files)} bytes={total} native_elf_candidates={candidates}; launch_chain=unverified")
        run_container(args.command, source=source, state=True)
    elif args.command in {"steam-bootstrap", "steam-local"}:
        if args.command == "steam-bootstrap" and not args.allow_bootstrap_egress:
            raise GuardError("owner Steam bootstrap requires explicit --allow-bootstrap-egress")
        if args.command == "steam-local" and args.allow_bootstrap_egress:
            raise GuardError("strict-local always uses --network none")
        if not sys.stdin.isatty() or not sys.stdout.isatty():
            raise GuardError("owner Steam UI requires a human terminal; agents must stop at the prepared handoff")
        # A preparation guard, not a measured supported GMod minimum.
        memory = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
        if int(memory["MemAvailable"].split()[0]) < 3 * 1024**2:
            raise GuardError("owner bootstrap needs at least 3 GiB currently available RAM; release other work first")
        run_container(args.command, wayland=parent_socket(args.parent_wayland), state=True, interactive=True)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    try:
        main()
    except (GuardError, ValueError, OSError, subprocess.SubprocessError, KeyboardInterrupt) as error:
        print(f"client_prepare_error={error}", file=sys.stderr)
        sys.exit(1)
