import './ui/workflow.css';
import { initTheme, mountFloatingThemeToggle, mountThemeToggle } from './ui/theme';

const url = new URL(location.href);
const studio = document.querySelector<HTMLElement>('.studio-app')!;
const route = document.querySelector<HTMLElement>('#route-mount')!;
const isLanding = url.pathname === '/' && !url.search;

// The landing page keeps its fixed light art direction; every app route themes.
if (!isLanding) {
  initTheme();
  const headerToggle = document.querySelector<HTMLButtonElement>('#theme-toggle');
  if (headerToggle) mountThemeToggle(headerToggle);
}

function showRoute() {
  studio.hidden = true;
  route.hidden = false;
  if (!document.querySelector('.theme-toggle-floating')) mountFloatingThemeToggle();
}

async function start() {
  if (isLanding) {
    studio.hidden = true;
    route.hidden = true;
    const landing = document.createElement('div');
    landing.className = 'bf-land';
    landing.id = 'top';
    document.body.prepend(landing);
    const { mountLanding } = await import('./landing/landing');
    mountLanding(landing);
  } else if (/^\/login\/?$/.test(url.pathname)) {
    showRoute();
    const [{ mountCreatorLogin }, { liveServices }] = await Promise.all([
      import('./integrations/base44/creatorLogin'), import('./integrations/base44/browser'),
    ]);
    mountCreatorLogin(route, url, liveServices.login);
  } else if (/^\/capture\/?$/.test(url.pathname)) {
    showRoute();
    const { mountPhoneCapture } = await import('./features/capture/phoneCapture');
    await import('./features/capture/capture.css');
    const localBrowser = url.searchParams.get('mode') === 'local';
    const services = localBrowser
      ? (await import('./integrations/local/studio')).localServices
      : (await import('./integrations/base44/browser')).liveServices;
    const dispose = mountPhoneCapture(route, {
      localBrowser, creator: services.creator, uploads: services.uploads,
      signIn: 'signIn' in services ? services.signIn : undefined,
    });
    window.addEventListener('pagehide', (event) => { if (!event.persisted) dispose(); });
  } else if (/^\/vote(?:\/|$)/.test(url.pathname)) {
    showRoute();
    const [{ readBallotLink }, { mountBallot }] = await Promise.all([
      import('./features/voting/links'), import('./features/voting/ballot'),
    ]);
    const demo = url.searchParams.get('mode') === 'demo';
    const service = demo
      ? (await import('./integrations/local/studio')).localServices.voting
      : (await import('./integrations/base44/browser')).liveServices.voting;
    const dispose = mountBallot(route, { mode: demo ? 'demo' : 'live', session: readBallotLink(url), service });
    window.addEventListener('pagehide', (event) => { if (!event.persisted) dispose(); });
  } else {
    await import('./main');
  }
}

void start().catch(() => {
  showRoute();
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = 'Studio could not start. Reload to try again.';
  route.replaceChildren(message);
});
