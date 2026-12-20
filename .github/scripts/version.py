"""Choose the next alpha or a stable release for one SemVer core."""

import re
import subprocess
import sys

NUMBER = r"(?:0|[1-9][0-9]*)"


def select(channel, core, tags):
    if not re.fullmatch(rf"{NUMBER}\.{NUMBER}\.{NUMBER}", core):
        raise ValueError("Expected MAJOR.MINOR.PATCH without leading zeros")
    if core in tags:
        raise ValueError(f"{core} is already stable")
    if channel == "stable":
        return core
    if channel != "alpha":
        raise ValueError("Expected alpha or stable")
    prefix = f"{core}-alpha."
    numbers = [int(tag[len(prefix):]) for tag in tags
               if tag.startswith(prefix) and re.fullmatch(NUMBER, tag[len(prefix):])]
    return prefix + str(max(numbers, default=-1) + 1)


if __name__ == "__main__":
    tags = subprocess.check_output(["git", "tag"], text=True).splitlines()
    print(select(sys.argv[1], sys.argv[2], tags))
