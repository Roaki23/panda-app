"""Lokale Vor-Commit-Prüfung typischer Schlüssel; gibt niemals den gefundenen Wert aus."""
import re
import subprocess
import sys

MUSTER = [rb"gh[pousr]_[A-Za-z0-9]{20,}", rb"github_pat_[A-Za-z0-9_]{30,}",
          rb"sk-(?:proj-)?[A-Za-z0-9_-]{20,}", rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
          rb"AKIA[0-9A-Z]{16}"]

def main():
    namen = subprocess.check_output(["git", "diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"])
    befunde = []
    for name in namen.decode("utf-8").split("\0"):
        if not name:
            continue
        data = subprocess.check_output(["git", "show", ":" + name])
        if any(re.search(m, data) for m in MUSTER):
            befunde.append(name)
    if befunde:
        print("Mögliche Geheimnisse in: " + ", ".join(befunde))
        return 1
    print("Geheimnisprüfung: keine bekannten Schlüsselmuster in den vorgemerkten Dateien.")
    return 0

if __name__ == "__main__":
    sys.exit(main())
