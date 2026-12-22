"""Select the next release without creating a tag."""

import json
import os
import re
import subprocess
import sys

NUMBER = r"(?:0|[1-9][0-9]*)"


def select(channel, core, tags, expected=None, beta_ready=False):
    if not re.fullmatch(rf"{NUMBER}\.{NUMBER}\.{NUMBER}", core):
        raise ValueError("Expected MAJOR.MINOR.PATCH without leading zeros")
    if channel == "build":
        if expected:
            raise ValueError("An untagged build has no release version")
        return ""
    if core in tags:
        raise ValueError(f"{core} is already stable")

    def next_number(kind):
        prefix = f"{core}-{kind}."
        numbers = [int(tag[len(prefix):]) for tag in tags
                   if tag.startswith(prefix) and re.fullmatch(NUMBER, tag[len(prefix):])]
        return max(numbers, default=-1) + 1

    if channel == "stable":
        if core == "1.0.0" and (not beta_ready or not next_number("beta")):
            raise ValueError("Approve beta readiness before publishing 1.0.0")
        tag = core
    elif channel in ("alpha", "beta"):
        if channel == "alpha" and next_number("beta"):
            raise ValueError("Cannot return to alpha after beta")
        tag = f"{core}-{channel}.{next_number(channel)}"
    else:
        raise ValueError("Expected build, alpha, beta or stable")
    if expected is not None and tag != expected:
        raise ValueError(f"Expected {expected}, computed {tag}")
    return tag


def select_for_checkout(channel, core, expected, beta_ready):
    tags = subprocess.check_output(["git", "tag"], text=True).splitlines()
    if expected in tags:
        target = subprocess.check_output(
            ["git", "show-ref", "--verify", "--hash", f"refs/tags/{expected}"], text=True).strip()
        if target != os.environ["GITHUB_SHA"]:
            raise ValueError(f"{expected} does not point to the tested commit")

        # A failed upload can leave a tag and a draft for the same commit
        repo = os.environ["GITHUB_REPOSITORY"]
        pages = json.loads(subprocess.check_output(
            ["gh", "api", "--paginate", "--slurp", f"repos/{repo}/releases?per_page=100"], text=True))
        if any(r["tag_name"] == expected and not r["draft"] for page in pages for r in page):
            raise ValueError(f"{expected} is already published")
        tags.remove(expected)

    tag = select(channel, core, tags, expected, beta_ready)
    if tag == "1.0.0-alpha.2":
        subprocess.run(["git", "merge-base", "--is-ancestor", "refs/tags/1.0.0-alpha.1", "HEAD"], check=True)
    return tag


if __name__ == "__main__":
    channel, core, expected, ready = sys.argv[1:]
    print(select_for_checkout(channel, core, expected, ready == "true"))
