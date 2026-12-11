import type { createBase44Services } from './client.ts';
import { creatorLoginReturn } from './loginReturn.ts';

export function mountCreatorLogin(host: HTMLElement, url: URL, login: ReturnType<typeof createBase44Services>['login']) {
  const destination = creatorLoginReturn(url.origin, url.searchParams.get('from_url') ?? '/studio')
    ?? new URL('/studio?mode=live', url.origin);
  const doc = host.ownerDocument;
  const view = doc.defaultView!;
  const panel = doc.createElement('section');
  panel.className = 'studio-workflow-card studio-login';

  const heading = doc.createElement('h1');
  heading.textContent = 'Sign in to Base44';
  const status = doc.createElement('p');
  status.className = 'studio-workflow-note';
  status.setAttribute('role', 'status');
  status.hidden = true;

  const google = doc.createElement('button');
  google.type = 'button';
  google.textContent = 'Continue with Google';

  const form = doc.createElement('form');
  form.method = 'post';
  const emailLabel = doc.createElement('label');
  emailLabel.textContent = 'Email';
  const email = doc.createElement('input');
  email.type = 'email';
  email.name = 'email';
  email.autocomplete = 'username';
  email.required = true;
  emailLabel.append(email);

  const passwordLabel = doc.createElement('label');
  passwordLabel.textContent = 'Password';
  const password = doc.createElement('input');
  password.type = 'password';
  password.name = 'password';
  password.autocomplete = 'current-password';
  password.required = true;
  passwordLabel.append(password);

  const submit = doc.createElement('button');
  submit.type = 'submit';
  submit.textContent = 'Sign in with email';
  form.append(emailLabel, passwordLabel, submit);

  const back = doc.createElement('a');
  back.href = destination.href;
  back.textContent = destination.pathname === '/capture' ? 'Back to capture' : 'Back to Studio';

  function showStatus(message: string) {
    status.textContent = message;
    status.hidden = !message;
  }

  function setBusy(busy: boolean) {
    google.disabled = busy;
    submit.disabled = busy;
    form.setAttribute('aria-busy', String(busy));
  }

  google.addEventListener('click', () => {
    setBusy(true);
    showStatus('Opening Google sign-in…');
    const result = login.withGoogle(destination);
    if (result.status === 'ready') return;
    showStatus(result.status === 'failed' ? result.error.message : result.reason);
    setBusy(false);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    setBusy(true);
    showStatus('Signing in…');
    const result = await login.withEmail(email.value, password.value);
    password.value = '';
    if (result.status === 'ready') {
      view.location.replace(destination.href);
      return;
    }
    showStatus(result.status === 'failed' ? result.error.message : result.reason);
    setBusy(false);
  });

  view.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      showStatus('');
      setBusy(false);
    }
  });
  panel.append(heading, status, google, form, back);
  host.replaceChildren(panel);
}
