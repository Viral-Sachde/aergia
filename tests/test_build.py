"""The built extensions must match src/. Run build.py after changing src/."""
import unittest
from pathlib import Path


class Builds(unittest.TestCase):
    def test_builds_match_source(self):
        for src in Path("src").rglob("*.*"):
            for out in ("extension", "extension-firefox"):
                self.assertEqual(src.read_bytes(), (Path(out) / src.relative_to("src")).read_bytes(), src)


if __name__ == "__main__":
    unittest.main()
