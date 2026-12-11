export function publicHttpsOrigin(value: string | URL | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    const hostname = url.hostname.replace(/\.$/, '');
    const localName = hostname === 'localhost' || /\.(localhost|local|internal)$/i.test(hostname);
    const privateIpv4 = /^\d+(\.\d+){3}$/.test(hostname)
      && /^(127\.|0\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(hostname);
    const privateIpv6 = /^\[(::|fc|fd|fe[89ab])/i.test(hostname);
    return localName || privateIpv4 || privateIpv6 ? null : url.origin;
  } catch {
    return null;
  }
}
