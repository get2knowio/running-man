/** A GitHub organization's login, as the App's creation route takes it and the Settings page checks it before sending. */
export const ORGANIZATION = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

export const isOrganizationName = (text: string): boolean => ORGANIZATION.test(text);

/** Where the App's creation starts: under the organization when one is named, else under the account signed in to GitHub. */
export function newAppPath(options: { recreate?: boolean; owner?: string } = {}): string {
  const query = [options.recreate ? "recreate=1" : "", options.owner ? `owner=${encodeURIComponent(options.owner)}` : ""].filter(Boolean).join("&");
  return `/github-app/new${query ? `?${query}` : ""}`;
}
