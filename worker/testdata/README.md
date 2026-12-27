# Recorded worker output

`darwin-cli-0.5.0.txt` is what release 0.5.0's worker printed, and every command it ran, for the
commands and the eight fake-Mac configurations of `worker/darwin-transcript.ts`. It was made by
running that same script against a checkout of the 0.5.0 sources:

```sh
git archive v0.5.0 | tar -x -C /tmp/rm-0.5.0 && ln -s "$PWD/node_modules" /tmp/rm-0.5.0/node_modules
cp worker/darwin-transcript.ts /tmp/ && (cd /tmp/rm-0.5.0 && bun /tmp/darwin-transcript.ts /tmp/rm-0.5.0) > worker/testdata/darwin-cli-0.5.0.txt
```

It is a recording against the suite's fake Mac and fake engine, not against a real Mac.
`worker/darwin-compat.test.ts` holds the current worker to it: on macOS the worker may say more
than 0.5.0 did (what it offers; the label its runners carry) and may ask the machine which
operating system it is, and nothing else may differ. Do not regenerate it from a later release.
