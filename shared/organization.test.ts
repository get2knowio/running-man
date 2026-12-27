import { describe, expect, test } from "bun:test";
import { isOrganizationName, newAppPath } from "./organization";

describe("a GitHub organization's name", () => {
  test.each(["my-org", "a", "Octo9", "x".repeat(39)])("%s is one", (name) => expect(isOrganizationName(name)).toBe(true));
  test.each(["", "-lead", "two words", "../evil", "a/b", "org?x=1", "x".repeat(40), "ünï"])("%j is not", (name) => expect(isOrganizationName(name)).toBe(false));
});

describe("where the App's creation starts", () => {
  test.each([
    [{}, "/github-app/new"],
    [{ recreate: true }, "/github-app/new?recreate=1"],
    [{ owner: "my-org" }, "/github-app/new?owner=my-org"],
    [{ recreate: true, owner: "my-org" }, "/github-app/new?recreate=1&owner=my-org"],
    [{ recreate: true, owner: "" }, "/github-app/new?recreate=1"],
  ])("%j: %s", (options, path) => expect(newAppPath(options)).toBe(path));
});
