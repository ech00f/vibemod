"""Strict content-only import. No Steam metadata, credentials, symlinks, or overwrites."""
import os
from pathlib import Path
import shutil
import stat
import uuid

EXCLUDED_DIRS = {"cfg", "data", "download", "downloads", "addons", "screenshots", "demos", "logs", "cache"}
FORBIDDEN = {".steam", "steamapps", "userdata", "config", "loginusers.vdf", "config.vdf", "compatdata", "session"}
MAX_FILES = 250_000
MAX_BYTES = 24 * 1024**3


def blocked(relative):
    lowered = [part.lower() for part in relative.parts]
    return any(part in FORBIDDEN or part.startswith("ssfn") for part in lowered) or (
        len(lowered) > 1 and lowered[0] == "garrysmod" and lowered[1] in EXCLUDED_DIRS
    )


def inspect_source(source):
    source = Path(source)
    if not source.is_absolute() or source.is_symlink() or source.resolve() != source:
        raise ValueError("source must be an absolute canonical directory without symlink components")
    if not source.is_dir() or not (source / "garrysmod/gameinfo.txt").is_file():
        raise ValueError("source must be the app 4000 game directory containing garrysmod/gameinfo.txt")
    if (source / "garrysmod").is_symlink() or (source / "garrysmod/gameinfo.txt").is_symlink():
        raise ValueError("game metadata symlinks are not accepted")
    for part in source.parts:
        if part.lower() in {".steam", "config", "userdata", "compatdata", "session"}:
            raise ValueError("Steam/session roots are not import sources")
    candidates = 0
    for directory in (source / "bin/linux32", source / "bin/linux64"):
        if (source / "bin").is_symlink() or directory.is_symlink() or directory.resolve() != directory:
            raise ValueError("native binary directory and its parents must not be symlinks")
        if directory.is_dir():
            for index, entry in enumerate(directory.iterdir()):
                if index >= 128:
                    break
                if entry.is_symlink() or not entry.is_file():
                    continue
                with entry.open("rb") as handle:
                    header = handle.read(20)
                if header[:4] == b"\x7fELF" and header[4:6] in (b"\x01\x01", b"\x02\x01"):
                    machine = int.from_bytes(header[18:20], "little")
                    if machine in (3, 62):
                        candidates += 1
    if not candidates:
        raise ValueError("no native x86/x86_64 ELF candidate in bin/linux32 or bin/linux64; Windows/Proton is not accepted")
    files = []
    total = 0
    for root, directories, names in os.walk(source, followlinks=False):
        relative_root = Path(root).relative_to(source)
        kept = []
        for name in sorted(directories):
            relative = relative_root / name
            if blocked(relative):
                continue
            if (source / relative).is_symlink():
                raise ValueError("symlinks in imported content are not accepted")
            kept.append(name)
        directories[:] = kept
        for name in sorted(names):
            relative = relative_root / name
            if blocked(relative):
                continue
            info = (source / relative).lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("only regular files without hardlinks are accepted")
            total += info.st_size
            files.append((relative, info.st_size, info.st_mtime_ns, info.st_mode))
            if len(files) > MAX_FILES or total > MAX_BYTES:
                raise ValueError("source exceeds the bounded 250000-file / 24 GiB content import budget")
    return files, total, candidates


def copy_native(source, home):
    source, home = Path(source), Path(home)
    if home != Path("/home/vibemod") or (home / ".vibemod-client-owned").read_text().strip() != "native-client-m0:v1":
        raise ValueError("destination is not the owned VibeMod state volume")
    destination = home / "library/steamapps/common/GarrysMod"
    parent = destination.parent
    cursor = home
    for part in parent.relative_to(home).parts:
        cursor /= part
        if cursor.is_symlink():
            raise ValueError("destination parents must not be symlinks")
    if destination.exists() or destination.is_symlink():
        raise ValueError("app4000 destination already exists; refusing overwrite")
    files, total, candidates = inspect_source(source)
    if shutil.disk_usage(home).free < total + 2 * 1024**3:
        raise ValueError("import needs its content size plus a 2 GiB free-space reserve")
    parent.mkdir(parents=True, exist_ok=True)
    staging = parent / (".vibemod-import-" + uuid.uuid4().hex)
    staging.mkdir(mode=0o700)
    try:
        for relative, size, mtime, mode in files:
            origin = source / relative
            current = origin.lstat()
            if not stat.S_ISREG(current.st_mode) or current.st_size != size or current.st_mtime_ns != mtime:
                raise ValueError("source changed during import")
            target = staging / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            descriptor = os.open(origin, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(descriptor, "rb") as reader, target.open("xb") as writer:
                shutil.copyfileobj(reader, writer, 1024 * 1024)
            target.chmod(0o700 if mode & 0o111 else 0o600)
        if destination.exists() or destination.is_symlink():
            raise ValueError("destination appeared during import")
        staging.rename(destination)
    except BaseException:
        # This path was created above under a fixed owned volume, never supplied by a caller.
        if staging.parent != parent or not staging.name.startswith(".vibemod-import-") or staging.is_symlink():
            raise RuntimeError("unsafe staging cleanup path")
        shutil.rmtree(staging)
        raise
    print(f"imported_content_files={len(files)} bytes={total} native_elf_candidates={candidates}")
    print("steam_registration=manual launch_chain=unverified client_readiness=unverified")
