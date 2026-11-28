/*
 * Picture servers that only answer with their site's own referrer, which a web page can't send: the web version loads
 * their pictures through the Worker. By site. The website and the Worker both use this list.
 */
export const PICTURE_HOSTS: Record<string, string[]> = {
  'mangapill.com': ['cdn.readdetectiveconan.com']
}

/** The site a picture must be asked for with, or null when it loads by itself. */
export function pictureSite(img: string): string | null {
  const host = /^https:\/\/([^/:?#@]+)\//.exec(img)?.[1]
  if (!host) return null
  return Object.keys(PICTURE_HOSTS).find((s) => PICTURE_HOSTS[s].includes(host)) ?? null
}
