"""Strict-local import contracts on disposable synthetic files, never host game data."""
import contextlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import import_native as native


class NativeImportTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="vibemod-native-guard-")
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.source = self.base / "source"
        self.home = self.base / "home"
        for directory in (self.source / "bin/linux64", self.source / "garrysmod/materials",
                          self.source / "garrysmod/cfg", self.home):
            directory.mkdir(parents=True)
        header = bytearray(20)
        header[:6] = b"\x7fELF\x02\x01"
        header[18:20] = (62).to_bytes(2, "little")
        (self.source / "bin/linux64/candidate").write_bytes(header)
        (self.source / "garrysmod/gameinfo.txt").write_text("synthetic gameinfo\n")
        self.item = self.source / "garrysmod/materials/item"
        self.item.write_bytes(b"allowed")
        (self.home / ".vibemod-client-owned").write_text("native-client-m0:v1\n")
        self.destination = self.home / "library/steamapps/common/GarrysMod"
        # Map only the fixed container home to a disposable state-volume fixture.
        self.path_patch = patch.object(native, "Path", lambda value=".": self.home if str(value) == "/home/vibemod" else Path(value))
        self.path_patch.start()
        self.addCleanup(self.path_patch.stop)

    def copy(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            native.copy_native(self.source, Path("/home/vibemod"))
        return output.getvalue()

    def assert_unpublished(self):
        self.assertFalse(self.destination.exists())
        self.assertEqual(list(self.destination.parent.glob(".vibemod-import-*")), [])
        self.assertEqual([path.relative_to(self.home) for path in self.home.rglob("*") if path.is_file()],
                         [Path(".vibemod-client-owned")])
        self.assertEqual((self.home / ".vibemod-client-owned").read_text(), "native-client-m0:v1\n")

    def test_changed_materials_parent_cannot_import_excluded_configuration(self):
        (self.source / "garrysmod/cfg/item").write_bytes(b"SYNTHETIC_EXCLUDED_CONFIGURATION")
        unrelated = self.destination.parent / ".vibemod-import-unrelated"
        unrelated.mkdir(parents=True)
        (unrelated / "keep").write_bytes(b"prior state")
        original_open = os.open
        original_read = os.read
        read_payloads = []
        swapped = False

        def record_read(descriptor, size):
            payload = original_read(descriptor, size)
            read_payloads.append(payload)
            return payload

        def swap_before_open(path, flags, *args, **kwargs):
            nonlocal swapped
            if Path(path).name == "item" and not swapped:
                directory = self.item.parent
                moved = directory.with_name("materials-before-swap")
                self.assertEqual(directory.parent, self.source / "garrysmod")
                self.assertFalse(directory.is_symlink())
                self.assertFalse(moved.exists())
                directory.rename(moved)
                directory.symlink_to("cfg", target_is_directory=True)
                swapped = True
            return original_open(path, flags, *args, **kwargs)

        with patch.object(native.os, "open", side_effect=swap_before_open), \
             patch.object(native.os, "read", side_effect=record_read), self.assertRaises((ValueError, OSError)):
            self.copy()
        self.assertTrue(swapped)
        self.assertNotIn(b"SYNTHETIC_EXCLUDED_CONFIGURATION", b"".join(read_payloads))
        self.assertFalse(self.destination.exists())
        self.assertEqual(list(self.destination.parent.glob(".vibemod-import-*")), [unrelated])
        self.assertEqual((unrelated / "keep").read_bytes(), b"prior state")
        self.assertEqual({path.relative_to(self.home): path.read_bytes() for path in self.home.rglob("*") if path.is_file()}, {
            Path(".vibemod-client-owned"): b"native-client-m0:v1\n",
            unrelated.relative_to(self.home) / "keep": b"prior state",
        })

    def test_source_growth_after_inspection_cannot_exceed_import_budget(self):
        original_open = os.open
        grown = False

        def grow_before_open(path, flags, *args, **kwargs):
            nonlocal grown
            if Path(path).name == "item" and not grown:
                self.item.write_bytes(b"x" * 4096)
                grown = True
            return original_open(path, flags, *args, **kwargs)

        with patch.object(native, "MAX_BYTES", 1024), \
             patch.object(native.os, "open", side_effect=grow_before_open), self.assertRaises((ValueError, OSError)):
            self.copy()
        self.assertTrue(grown)
        self.assert_unpublished()

    def test_legitimate_content_at_exact_limits_excludes_sensitive_subtrees(self):
        (self.item.parent / "empty").write_bytes(b"")
        self.item.chmod(0o755)
        for relative in ("garrysmod/cfg/item", "garrysmod/data/item", "garrysmod/addons/item",
                         "garrysmod/logs/item", "config/item", "userdata/item", "session/item",
                         "steamapps/item", "ssfn123", "loginusers.vdf"):
            path = self.source / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"SYNTHETIC_EXCLUDED_SECRET" * 4096)
        with patch.object(native, "MAX_FILES", 4), patch.object(native, "MAX_BYTES", 46):
            output = self.copy()
        copied = {str(path.relative_to(self.destination)): path.read_bytes()
                  for path in self.destination.rglob("*") if path.is_file()}
        self.assertEqual(copied, {
            "bin/linux64/candidate": (self.source / "bin/linux64/candidate").read_bytes(),
            "garrysmod/gameinfo.txt": b"synthetic gameinfo\n", "garrysmod/materials/item": b"allowed",
            "garrysmod/materials/empty": b"",
        })
        self.assertEqual((self.destination / "garrysmod/materials/item").stat().st_mode & 0o777, 0o700)
        self.assertIn("imported_content_files=4 bytes=46 native_elf_candidates=1", output)
        self.assertIn("client_readiness=unverified", output)
        self.assertNotIn("SYNTHETIC_EXCLUDED_SECRET", output)

    def test_admitted_file_and_aggregate_limits_reject_without_promotion(self):
        for limits in ({"MAX_FILES": 2}, {"MAX_BYTES": 45}):
            with self.subTest(limits=limits), patch.multiple(native, **limits), self.assertRaisesRegex(ValueError, "budget"):
                self.copy()
            self.assert_unpublished()

    def test_growth_during_copy_reads_only_admitted_size_plus_one(self):
        original_read = os.read
        inode = self.item.stat().st_ino
        lengths = []

        def grow_after_read(descriptor, size):
            content = original_read(descriptor, size)
            if os.fstat(descriptor).st_ino == inode:
                lengths.append(len(content))
                if len(lengths) == 1:
                    self.item.write_bytes(b"x" * 4096)
            return content

        with patch.object(native, "MAX_BYTES", 1024), \
             patch.object(native.os, "read", side_effect=grow_after_read), self.assertRaises(ValueError):
            self.copy()
        self.assertEqual(lengths, [7, 1])
        self.assert_unpublished()

    def test_shrink_during_copy_rejects_without_promotion(self):
        original_read = os.read
        inode = self.item.stat().st_ino
        changed = False

        def shrink_after_read(descriptor, size):
            nonlocal changed
            content = original_read(descriptor, size)
            if os.fstat(descriptor).st_ino == inode and not changed:
                self.item.write_bytes(b"")
                changed = True
            return content

        with patch.object(native.os, "read", side_effect=shrink_after_read), self.assertRaises(ValueError):
            self.copy()
        self.assertTrue(changed)
        self.assert_unpublished()

    def test_same_size_change_with_restored_mtime_is_rejected(self):
        original_read = os.read
        before = self.item.stat()
        changed = False

        def rewrite_after_read(descriptor, size):
            nonlocal changed
            content = original_read(descriptor, size)
            if os.fstat(descriptor).st_ino == before.st_ino and not changed:
                self.item.write_bytes(b"changed")
                os.utime(self.item, ns=(before.st_atime_ns, before.st_mtime_ns))
                changed = True
            return content

        with patch.object(native.os, "read", side_effect=rewrite_after_read), self.assertRaises(ValueError):
            self.copy()
        self.assertTrue(changed)
        self.assert_unpublished()

    def test_other_admitted_file_change_is_checked_before_promotion(self):
        original_read = os.read
        inode = self.item.stat().st_ino
        candidate = self.source / "bin/linux64/candidate"
        changed = False

        def rewrite_other_file(descriptor, size):
            nonlocal changed
            content = original_read(descriptor, size)
            if os.fstat(descriptor).st_ino == inode and not changed:
                candidate.write_bytes(b"x" * 20)
                changed = True
            return content

        with patch.object(native.os, "read", side_effect=rewrite_other_file), self.assertRaises(ValueError):
            self.copy()
        self.assertTrue(changed)
        self.assert_unpublished()

    def test_root_component_symlink_is_rejected(self):
        linked = self.base / "linked"
        linked.symlink_to(self.source, target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            native.copy_native(linked, Path("/home/vibemod"))
        self.assert_unpublished()

    def test_hardlinked_or_symlinked_content_is_rejected(self):
        for kind in ("hardlink", "symlink"):
            link = self.item.parent / kind
            if kind == "hardlink":
                os.link(self.item, link)
            else:
                link.symlink_to("item")
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                self.copy()
            self.assert_unpublished()
            self.assertEqual(link.parent.resolve(), self.item.parent.resolve())
            link.unlink()

    def test_existing_destination_is_never_overwritten(self):
        self.destination.mkdir(parents=True)
        (self.destination / "owner-file").write_bytes(b"prior state")
        with self.assertRaisesRegex(ValueError, "refusing overwrite"):
            self.copy()
        self.assertEqual(list(self.destination.iterdir()), [self.destination / "owner-file"])
        self.assertEqual((self.destination / "owner-file").read_bytes(), b"prior state")


if __name__ == "__main__":
    unittest.main()
