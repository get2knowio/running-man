# Recorded worker output

Two recordings of what a released worker printed, and of every command it ran, on the eight
fake-Mac configurations of `worker/darwin-transcript.ts`:

- `darwin-cli-0.5.1.txt`: release 0.5.1, for all twenty-four commands of that script. This is
  what `worker/darwin-compat.test.ts` holds the current worker to.
- `darwin-cli-0.5.0.txt`: release 0.5.0, for the first fourteen commands of the script, which
  were all of it when that recording was made. The same test holds the 0.5.1 recording to it, so
  that what 0.5.1 changed on a Mac is listed in one place rather than taken on trust.

Each was made by running the script against a checkout of that release's sources:

```sh
git archive v0.5.1 | tar -x -C /tmp/rm-0.5.1 && ln -s "$PWD/node_modules" /tmp/rm-0.5.1/node_modules
cp worker/darwin-transcript.ts /tmp/ && (cd /tmp/rm-0.5.1 && bun /tmp/darwin-transcript.ts /tmp/rm-0.5.1) > worker/testdata/darwin-cli-0.5.1.txt
```

Both recordings were made when `pair` took the pairing code as an argument, which a worker from
0.8.0 on refuses. The script hands the code to the worker it drives the way that worker takes it;
against a release before 0.8.0, add `--code-as-argument` after the directory. The section's name
is `pair <pairing>` either way.

The 0.5.1 recording was made from commit `93e4a45` (the merge that released 0.5.1), with the
script as it is here. The 0.5.0 recording was made the same way from `v0.5.0`, when the script
ended at its fourteenth command; running today's script against 0.5.0 gives the same lines for
those fourteen.

They are recordings against the suite's fake Mac and fake engine, not against a real Mac.

What may differ, and nothing else:

- From 0.5.0 to 0.5.1: `status` and `check` say what each runner is given, `check` says which
  user the image runs as (and reads it from the image), the usage text names `resources` and
  `hardening`, and the container list asks for the slot label.
- From 0.5.1 to now: the worker may say what it offers and the label its runners carry, and may
  ask the machine which operating system it is.

Do not regenerate either from a later release. When a release changes what a Mac's operator
reads, record that release beside these and list what it changed in the test.

## Activity (0.9.0)

- `linux-proc-stat-1.txt`, `linux-proc-stat-2.txt`, `linux-meminfo.txt`: captured on a Linux x64
  machine with 4 logical CPUs, the two `stat` files about a second apart. Real output.
- `darwin-vm_stat.txt`: **not a capture.** It is in the format `vm_stat` documents, with invented
  counts, because no Mac was at hand. Replace it with a real capture (and the expected figure in
  `worker/activity.test.ts`) when one is made; until then the macOS memory arithmetic is unverified.
