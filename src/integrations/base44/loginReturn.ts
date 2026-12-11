export function creatorLoginReturn(origin: string, destination: string | URL): URL | null {
  try {
    const requested = new URL(destination, origin);
    if (requested.origin !== origin || requested.username || requested.password || requested.hash
      || requested.searchParams.has('pair')) return null;

    if (/^\/capture\/?$/.test(requested.pathname)) return new URL('/capture', origin);
    if (requested.pathname !== '/' && !/^\/studio\/?$/.test(requested.pathname)) return null;

    const studio = new URL('/studio?mode=live', origin);
    const projectIds = requested.searchParams.getAll('project');
    if (projectIds.length === 1 && /^[a-f0-9]{24}$/i.test(projectIds[0])) {
      studio.searchParams.set('project', projectIds[0]);
    }
    return studio;
  } catch {
    return null;
  }
}
