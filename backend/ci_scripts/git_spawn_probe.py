import os
import shutil
import subprocess
import sys
import tempfile
import time

d = tempfile.mkdtemp()
subprocess.run(["git", "init", "-q"], cwd=d, check=True)
cands: list[tuple[str, str]] = [("PATH git", shutil.which("git") or "git")]
git_root = os.path.join(os.environ.get("PROGRAMFILES", ""), "Git")
for here, _dirs, files in os.walk(git_root):
    if here.count(os.sep) - git_root.count(os.sep) <= 4 and "git.exe" in files:
        cands.append((os.path.relpath(here, git_root), os.path.join(here, "git.exe")))
print("PATH:", os.environ.get("PATH"))
for label, exe in cands:
    t = time.perf_counter()
    for _ in range(100):
        subprocess.run([exe, "for-each-ref"], cwd=d, capture_output=True)
    print(f"{label} {exe}: {(time.perf_counter() - t) * 10:.1f} ms per call")
t = time.perf_counter()
for _ in range(100):
    subprocess.run([sys.executable, "-c", "pass"], capture_output=True)
print(f"python -c pass: {(time.perf_counter() - t) * 10:.1f} ms per call")
