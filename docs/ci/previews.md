# Review a documentation change

Open **View deployment** for `docs-preview-<number>` on the pull request. The link appears after GitHub Pages serves the viewer and the site built for that revision. The check summary links to the same viewer while publication is pending

Use the document menu to switch between the landing page, Guide chapters, Markdown sources and `llms.txt`. Copy the address of a chapter to share it. The address includes the pull request number and commit ID. A link to an earlier revision offers to open the latest one

## Build and check the preview locally

From the repository root, use Node.js 24, Python 3 and Chrome. The browser test uses the Playwright version pinned in `tools/wasm`. It serves the local build to Chrome and supplies GitHub responses for an open, updated, closed and merged pull request

```bash
work=$(mktemp -d)
bash .github/scripts/site.sh "$work/site"
python3 -B .github/scripts/preview/bundle.py "$work/site" > "$work/preview.json"
npm ci --prefix tools/wasm --ignore-scripts --no-audit --no-fund
CHROME_BIN=$(command -v google-chrome) NODE_PATH=tools/wasm/node_modules \
  node .github/scripts/preview/browser.cjs "$work/preview.json"
python3 -B -m unittest discover .github/scripts
```

With a `guide/` directory, the site build calls `guide/ci.sh` to run the examples and generate the book. This step downloads the pinned tools. Without it, the site consists of `docs/`. Files outside the published site, such as the root README, keep their regular [documentation checks](architecture.md)

## Publication and cleanup

The read-only **Documentation preview** workflow builds the proposed merge, tests it in Chrome and uploads a site archive. It can run code from the pull request. The locked Nix graph tracks the site sources and checks the Guide index when present

**Pages** runs from `main`. It matches each successful build to an open pull request, repository, branch and head SHA. It verifies the archive digest and reads regular files into a bounded JSON document. The publisher never extracts or executes that archive. Each preview is limited to 512 files, 4 MiB per file and 16 MiB in total. The public site can hold 128 MiB of encoded preview data

The trusted viewer displays unreviewed content in a sandboxed frame with an opaque origin. The toolbar checks the pull request on GitHub before loading its data. Treat example output as a demonstration. The preview does not certify proofs or authorize a release

A new commit replaces the preview once its build succeeds. On close or merge, **Documentation preview** finishes without checking out code or uploading an archive. Its completion wakes **Pages** on `main`. Pages checks the open pull requests again, removes closed previews from the site, marks their deployments inactive and deletes their preview archives

The viewer checks GitHub when you open a link. A merged link opens the published site. A closed link reports that the preview is unavailable. If a merge conflict prevents the close workflow from running, the next Pages run catches up. The existing weekly **Sync upstream** run also triggers this check. Run **Pages** on `main` to reconcile immediately

Preview builds retain their archives for up to 30 days. If an open preview expires, rerun **Documentation preview** for the current head. To recover from a failed publication or cleanup, run **Pages** on `main`. The workflow rebuilds the set of live previews and rechecks the published files before posting a deployment
