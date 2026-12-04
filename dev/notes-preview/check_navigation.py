from pathlib import Path
import subprocess
import sys

folder = Path(__file__).resolve().parent
for suite in ("navigation_matrix", "character_arrows", "command_right", "warning_arrow", "selection", "flavor"):
    subprocess.run([sys.executable, f"check_{suite}.py"], cwd=folder, check=True)
    print(f"{suite} passed", flush=True)
