"""The built extensions must match src/. Run build.py after changing src/."""
import re
import unittest
from pathlib import Path

OUT = ("extension", "extension-firefox")


class Builds(unittest.TestCase):
    def test_builds_match_source(self):
        for src in Path("src").rglob("*.*"):
            for out in OUT:
                built = (Path(out) / src.relative_to("src")).read_bytes()
                self.assertEqual(src.read_bytes(), re.sub(rb"\?v=[0-9a-f]{8}", b"", built), src)

    def test_every_file_is_asked_for_by_the_same_version(self):
        for out in OUT:
            text = (Path(out) / "app.html").read_text() + "".join(f.read_text() for f in Path(out).glob("*.js"))
            self.assertEqual(len(set(re.findall(r"\?v=([0-9a-f]{8})", text))), 1)
            self.assertNotRegex(text, r"""(?:from |import\(|new URL\()'\./[\w-]+\.(?:js|wasm)'|(?:href|src)="[\w-]+\.(?:css|js)\"""")


if __name__ == "__main__":
    unittest.main()
