# Evidence: which hosts a pull and a package fetch use (for the default allow list, D11)

> **What this is, and is not.** On 2027-01-01, while the default allow list was being extended by the owner's decision (D11), each public service below was asked for one thing, anonymously, and the hosts that answered or that the request was sent on to were written down. **These requests were made from outside any sandbox**, from the machine the list was written on, through that machine's outgoing proxy. **Nothing here was run with `sbx`, in a sandbox, or by a real `docker pull`, `npm`, `pip`, `apt`, `apk`, `go` or `cargo`.** Whether a job in a sandbox can use these names is acceptance rows B-33a and B-33b of [acceptance-sbx-mac.md](./acceptance-sbx-mac.md): **LIVE VALIDATION PENDING**.

## Observed

Each line is one HTTPS request made by hand-written client code that follows no redirect, so that the host a download is sent on to is read from the answer and not guessed.

| Service | What was asked | What was seen |
| --- | --- | --- |
| Docker Hub | `GET https://registry-1.docker.io/v2/` | 401, naming the token service `https://auth.docker.io/token` (service `registry.docker.io`) |
| Docker Hub | a pull token from `auth.docker.io`; then the manifest, and the configuration and first layer, of three public images (two official ones, one of an organization) from `registry-1.docker.io` | every blob request answered 307 to `production.cloudfront.docker.com` — six of six. **None was sent to `production.cloudflare.docker.com`** |
| Docker Hub | `GET https://production.cloudflare.docker.com/` and the same for `production.cloudfront.docker.com` | both names answer (403 for a bare request) |
| GitHub's container registry | `GET https://ghcr.io/v2/`; a token from `https://ghcr.io/token`; a manifest and first layer of one public image | the layer request answered 307 to `pkg-containers.githubusercontent.com` |
| npm | the metadata of one package from `registry.npmjs.org`, then its archive | the archive's address is on `registry.npmjs.org`; 200, no redirect |
| PyPI | the JSON record of one project from `pypi.org` | every file's address is on `files.pythonhosted.org` |
| Go | a version list and a module archive from `proxy.golang.org`; a lookup at `sum.golang.org` | 200 each, no redirect |
| Rust | `https://index.crates.io/config.json`; a download through the API of `crates.io`; one archive from `static.crates.io` | the configuration names `https://static.crates.io/crates` for downloads and `https://crates.io` for the API; the API's download answered 302 to `static.crates.io`; the archive 200 |

## Not observed

| Names | Why they are on the list all the same (or are not) | What is not known |
| --- | --- | --- |
| `production.cloudflare.docker.com` | **it is not: the owner had the name removed from the list on 2027-01-01, because no pull that was tried was sent to it.** It was on the list as first built, as the layer host Docker has long published for Docker Hub; it still answers by name | whether any pull is sent to it now |
| `deb.debian.org`, `security.debian.org`, `archive.ubuntu.com`, `security.ubuntu.com`, `ports.ubuntu.com` | the names Debian's and Ubuntu's images are configured with; `ports.ubuntu.com` serves ARM64 | could not be reached from where this was written: nothing was asked of them. Whether a download is sent on to a mirror under another name |
| `dl-cdn.alpinelinux.org` | the name Alpine's images are configured with | the same |
| `cdn.alpinelinux.org` | added by the owner's decision of 2027-01-01 after the first real jobs: REPORTED by the operator (not verified by us; [live-run-2027-01-01-fourth.md](./live-run-2027-01-01-fourth.md)) as the name `apk` asked for in a `docker build`, and blocked | nothing was asked of it by this project. Whether it answers from a sandbox; whether a download is sent on to a further name |
| `dhi.io` | added by the same decision: REPORTED as the apt source the sandbox's own image is set up with, and blocked (`apt-get update` exits 100) | the same. Which paths of it the image asks for, and whether it needs a sign-in, were not reported |
| `productionresultssa0` … `productionresultssa19.blob.core.windows.net` | GitHub's part of the list, not this file's subject, recorded here because it changed with the same decision: twenty exact names in place of number 4 alone. Number 4 was reported used (first round), number 9 reported blocked (fourth run) | the other eighteen were never reported as used or blocked. That GitHub's published list names exactly these twenty: not checked — that page could not be reached from where this was written. **Since the fifth run (REPORTED 2027-01-02): number 30 was blocked and a job's log lost. By the owner's decision of that day the default list holds the one pattern `*.blob.core.windows.net` instead — never reported tried on the tool — and 140 exact names (0 to 19, 30 to 49, 100 to 199, as GitHub's meta endpoint was reported to name) only with `--wildcards none`.** The answer of that endpoint was not received |

**Plain HTTP.** `apt` uses `http://` for the Debian and Ubuntu archives unless an image is set up otherwise. The worker gives the tool a host name and nothing else (`sbx policy allow network --sandbox <name> <host>`); what the tool does with a rule for a bare name on port 80 was never reported to this project, and was not tried. Row B-33b.

**Not on the list, and known to be used by some pulls**: nothing was seen. A registry that moves its downloads to a further host breaks pulls until the owner adds it; `running-man-worker engine blocked` names it.
