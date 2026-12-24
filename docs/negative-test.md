# Negative test: an amd64-only image is refused

Shows that Running Man refuses anything that is not native ARM64 **before** GitHub
learns of a runner. Needs a working installation with a paired Mac running
`running-man-worker run`.

1. Open the repository's **Settings → Actions → Runners** in GitHub and keep it
   visible.
2. In the dashboard's **Settings**, set the runner image to an amd64-only image,
   for example `amd64/ubuntu:24.04`, and save.
3. Click **Start one runner**.
4. Expected:
   - the dashboard shows **failed** with a reason naming the image platform
     (`image_missing_arm64` or `image_not_arm64`, with the observed value);
   - GitHub's runner list never shows a runner for this attempt, during it or
     afterwards;
   - the runner record shows no GitHub runner id.
5. Open the runner record, choose **Download redacted evidence** and save it as
   `specs/002-first-arm64-job/evidence/negative.json`.
6. Restore the image: `ghcr.io/actions/actions-runner:latest`.

The same refusal can be seen on the Mac alone, without the server:

```sh
running-man-worker check --image amd64/ubuntu:24.04   # exit code 3
```
