import os
import shutil
import subprocess
import sys
import tempfile
import time

d = tempfile.mkdtemp()
subprocess.run(["git", "init", "-q"], cwd=d, check=True)
cands: list[tuple[str, str]] = [("PATH git", shutil.which("git") or "git")]
for sub in (("cmd",), ("bin",), ("mingw64", "bin")):
    exe = os.path.join(os.environ.get("PROGRAMFILES", ""), "Git", *sub, "git.exe")
    if os.path.exists(exe):
        cands.append(("/".join(sub), exe))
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
