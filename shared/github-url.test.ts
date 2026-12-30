import { expect, test } from "bun:test";
import { githubPage } from "./github-url";

test("only an https page of github.com is a link", () => {
  expect(githubPage("https://github.com/octo/repo/actions/runs/1/job/2")).toBe("https://github.com/octo/repo/actions/runs/1/job/2");
  for (const other of [
    "http://github.com/octo/repo/actions/runs/1/job/2",
    "https://github.com.example.org/octo/repo",
    "https://example.org/github.com/octo/repo",
    "https://github.com@example.org/octo/repo",
    "javascript:alert(1)",
    "//github.com/octo/repo",
    "/octo/repo",
    "",
    null,
    undefined,
  ]) expect(githubPage(other)).toBeNull();
});
