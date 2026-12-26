const httpHref = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    const { protocol, href } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? href : null;
  } catch {
    return null;
  }
};

/**
 * Where an article's Comments link leads: null when its feed gives none, or when the article
 * itself is its discussion (as Ask HN posts are), which its own link reaches already.
 */
export function commentsLink(entry: {
  link: string | null;
  commentsUrl?: string | null | undefined;
}): string | null {
  const url = httpHref(entry.commentsUrl);
  return url === httpHref(entry.link) ? null : url;
}
