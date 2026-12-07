"""Strict content-only import. No Steam metadata, credentials, symlinks, or overwrites."""
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import stat
import uuid

EXCLUDED_DIRS = {"cfg", "data", "download", "downloads", "addons", "screenshots", "demos", "logs", "cache"}
FORBIDDEN = {".steam", "steamapps", "userdata", "config", "loginusers.vdf", "config.vdf", "compatdata", "session"}
MAX_FILES = 250_000
MAX_BYTES = 24 * 1024**3
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC


def blocked(relative):
    lowered = [part.lower() for part in relative.parts]
    return any(part in FORBIDDEN or part.startswith("ssfn") for part in lowered) or (
        len(lowered) > 1 and lowered[0] == "garrysmod" and lowered[1] in EXCLUDED_DIRS
    )


def identity(info):
    return info.st_dev, info.st_ino, info.st_mode, info.st_nlink


def snapshot(info):
    return identity(info), info.st_size, info.st_mtime_ns, info.st_ctime_ns


@contextmanager
def source_root(source):
    source = Path(source)
    if not source.is_absolute() or ".." in source.parts:
        raise ValueError("source must be an absolute canonical directory without symlink components")
    if any(part.lower() in {".steam", "config", "userdata", "compatdata", "session"} for part in source.parts):
        raise ValueError("Steam/session roots are not import sources")
    descriptor = os.open("/", DIRECTORY_FLAGS)
    try:
        for part in source.parts[1:]:
            child = os.open(part, DIRECTORY_FLAGS, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        yield descriptor
    finally:
        os.close(descriptor)


@contextmanager
def source_directory(root, relative, directories=None):
    descriptor = os.dup(root)
    try:
        cursor = Path()
        if directories is not None and snapshot(os.fstat(descriptor)) != snapshot(directories[cursor]):
            raise ValueError("source directory changed during import")
        for part in relative.parts:
            child = os.open(part, DIRECTORY_FLAGS, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
            cursor /= part
            if directories is not None and snapshot(os.fstat(descriptor)) != snapshot(directories[cursor]):
                raise ValueError("source directory changed during import")
        yield descriptor
    finally:
        os.close(descriptor)


@contextmanager
def source_file(root, relative, expected, directories):
    with source_directory(root, relative.parent, directories) as parent:
        current = os.stat(relative.name, dir_fd=parent, follow_symlinks=False)
        if snapshot(current) != snapshot(expected):
            raise ValueError("source changed during import")
        descriptor = os.open(relative.name, FILE_FLAGS, dir_fd=parent)
        try:
            if snapshot(os.fstat(descriptor)) != snapshot(expected):
                raise ValueError("source file changed while opening")
            yield descriptor
            if snapshot(os.fstat(descriptor)) != snapshot(expected):
                raise ValueError("source file changed while copying")
        finally:
            os.close(descriptor)


def native_candidates(root):
    candidates = 0
    for relative in (Path("bin/linux32"), Path("bin/linux64")):
        try:
            with source_directory(root, relative) as directory, os.scandir(directory) as entries:
                for index, entry in enumerate(entries):
                    if index >= 128:
                        break
                    before = os.stat(entry.name, dir_fd=directory, follow_symlinks=False)
                    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
                        continue
                    descriptor = os.open(entry.name, FILE_FLAGS, dir_fd=directory)
                    try:
                        if identity(os.fstat(descriptor)) != identity(before):
                            raise ValueError("native binary candidate changed during inspection")
                        header = os.read(descriptor, 20)
                    finally:
                        os.close(descriptor)
                    if header[:4] == b"\x7fELF" and header[4:6] in (b"\x01\x01", b"\x02\x01"):
                        if int.from_bytes(header[18:20], "little") in (3, 62):
                            candidates += 1
        except FileNotFoundError:
            continue
        except (NotADirectoryError, OSError) as error:
            raise ValueError("native binary directory and its parents must not be symlinks") from error
    if not candidates:
        raise ValueError("no native x86/x86_64 ELF candidate in bin/linux32 or bin/linux64; Windows/Proton is not accepted")
    return candidates


def source_snapshot(root):
    try:
        with source_directory(root, Path("garrysmod")) as game:
            metadata = os.stat("gameinfo.txt", dir_fd=game, follow_symlinks=False)
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_nlink != 1:
                raise ValueError("game metadata must be a regular file without symlinks or hardlinks")
    except FileNotFoundError as error:
        raise ValueError("source must be the app 4000 game directory containing garrysmod/gameinfo.txt") from error
    candidates = native_candidates(root)
    files, directories = [], {}
    total = 0

    def visit(directory, relative_root):
        nonlocal total
        directories[relative_root] = os.fstat(directory)
        with os.scandir(directory) as entries:
            for entry in entries:
                relative = relative_root / entry.name
                if blocked(relative):
                    continue
                info = os.stat(entry.name, dir_fd=directory, follow_symlinks=False)
                if stat.S_ISDIR(info.st_mode):
                    with source_directory(directory, Path(entry.name)) as child:
                        if identity(os.fstat(child)) != identity(info):
                            raise ValueError("source directory changed during inspection")
                        visit(child, relative)
                elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                    total += info.st_size
                    files.append((relative, info))
                    if len(files) > MAX_FILES or total > MAX_BYTES:
                        raise ValueError("source exceeds the bounded 250000-file / 24 GiB content import budget")
                else:
                    raise ValueError("only regular files/directories without symlinks or hardlinks are accepted")

    visit(root, Path())
    return files, total, candidates, directories


def verify_source(source, root, files, directories):
    with source_root(source) as current:
        if identity(os.fstat(current)) != identity(os.fstat(root)):
            raise ValueError("source root changed during import")
    for relative in directories:
        with source_directory(root, relative, directories):
            pass
    for relative, expected in files:
        with source_directory(root, relative.parent, directories) as parent:
            current = os.stat(relative.name, dir_fd=parent, follow_symlinks=False)
            if snapshot(current) != snapshot(expected):
                raise ValueError("source file changed during import")


def inspect_source(source):
    with source_root(source) as root:
        files, total, candidates, directories = source_snapshot(root)
        verify_source(source, root, files, directories)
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
    with source_root(source) as root:
        files, total, candidates, directories = source_snapshot(root)
        if shutil.disk_usage(home).free < total + 2 * 1024**3:
            raise ValueError("import needs its content size plus a 2 GiB free-space reserve")
        parent.mkdir(parents=True, exist_ok=True)
        staging = parent / (".vibemod-import-" + uuid.uuid4().hex)
        staging.mkdir(mode=0o700)
        owned_staging = staging.lstat()
        try:
            copied = 0
            for relative, expected in files:
                target = staging / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                with source_file(root, relative, expected, directories) as descriptor, target.open("xb") as writer:
                    remaining = expected.st_size
                    if remaining > min(total, MAX_BYTES) - copied:
                        raise ValueError("source exceeds the admitted aggregate import budget")
                    while remaining:
                        chunk = os.read(descriptor, min(1024 * 1024, remaining))
                        if not chunk:
                            raise ValueError("source shrank during import")
                        copied += len(chunk)
                        remaining -= len(chunk)
                        if copied > min(total, MAX_BYTES):
                            raise ValueError("source exceeds the admitted aggregate import budget")
                        writer.write(chunk)
                    if os.read(descriptor, 1):
                        raise ValueError("source grew during import")
                target.chmod(0o700 if expected.st_mode & 0o111 else 0o600)
            if copied != total:
                raise ValueError("copied content differs from the admitted import size")
            verify_source(source, root, files, directories)
            if destination.exists() or destination.is_symlink():
                raise ValueError("destination appeared during import")
            staging.rename(destination)
        except BaseException:
            # Verify this invocation's directory before deleting any staged content.
            if (staging.parent != parent or not staging.name.startswith(".vibemod-import-")
                    or staging.is_symlink() or identity(staging.lstat())[:3] != identity(owned_staging)[:3]):
                raise RuntimeError("unsafe staging cleanup path")
            shutil.rmtree(staging)
            raise
    print(f"imported_content_files={len(files)} bytes={total} native_elf_candidates={candidates}")
    print("steam_registration=manual launch_chain=unverified client_readiness=unverified")
