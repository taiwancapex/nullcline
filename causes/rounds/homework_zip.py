"""Packs the classroom version: python causes/rounds/homework_zip.py. The same files give the same bytes."""
import os
import zipfile

FOLDER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "worker", "public", "rounds-homework")
FILES = ("ASSIGNMENT.md", "grade.py", "instances.csv", "sites.csv", "sample.csv")
NAME = "taiwan-service-rounds.zip"

if __name__ == "__main__":
    with zipfile.ZipFile(os.path.join(FOLDER, NAME), "w") as z:
        for name in FILES:
            with open(os.path.join(FOLDER, name), "rb") as f:
                info = zipfile.ZipInfo("taiwan-service-rounds/" + name, (2026, 12, 27, 0, 0, 0))
                z.writestr(info, f.read().replace(b"\r\n", b"\n"), zipfile.ZIP_DEFLATED)
