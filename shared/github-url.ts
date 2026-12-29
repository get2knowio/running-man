/**
 * The one web host a link to a job may lead to. This server speaks to github.com alone (its API calls go to
 * api.github.com and nothing configures another), so an address that came back from GitHub and is not an https page
 * of github.com is not offered as a link: it is shown as words.
 */
export const GITHUB_WEB_HOST = "github.com";

/** The address when it is an https page on GitHub's own host; otherwise null. */
export function githubPage(url: string | null | undefined): string | null {
  if (typeof url !== "string" || url === "") return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === GITHUB_WEB_HOST && parsed.username === "" && parsed.password === "" ? parsed.href : null;
  } catch {
    return null;
  }
}
