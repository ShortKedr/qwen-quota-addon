"""Build the standalone installer archive from the allowlisted release files."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parent.parent
FILES = ("README.md", "install.cjs", "settings-document.cjs", "quota-check.cjs", "quota-footer.cjs")
ARCHIVE = ROOT / "dist" / "qwen-quota-addon.zip"


def main():
    ARCHIVE.parent.mkdir(exist_ok=True)
    with ZipFile(ARCHIVE, "w") as archive:
        names = FILES + (("LICENSE",) if (ROOT / "LICENSE").is_file() else ())
        for name in names:
            entry = ZipInfo(name)
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, (ROOT / name).read_bytes(), compress_type=ZIP_DEFLATED)
    print(ARCHIVE)


if __name__ == "__main__":
    main()
