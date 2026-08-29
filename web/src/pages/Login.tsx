import { LOGIN_URL } from '../lib/api';
import { Banner } from '../components/ui';

/** Reasons the callback can bounce someone back here. */
const REASONS: Record<string, string> = {
  no_access:
    'Your Discord account has no role that grants access to this instance. Ask an admin to map one of your roles.',
  state:
    'That sign-in attempt expired or was started in another tab. Please try again.',
  setup_token:
    'That setup link had already been used or expired. Restart the container to generate a new one, then check the logs.',
};

export function LoginPage({ reason }: { reason: string | null }) {
  return (
    <div className="centered">
      <div className="login-card">
        <div className="brand brand-large">
          <span className="brand-mark" aria-hidden="true">
            ⬢
          </span>
          <span>DockerDiscordControl</span>
        </div>

        <p className="muted">
          Monitor and control your Docker containers from Discord and from here.
        </p>

        {reason && <Banner kind={reason === 'no_access' ? 'error' : 'warn'}>{REASONS[reason] ?? 'Sign-in failed. Please try again.'}</Banner>}

        <a className="btn btn-primary btn-block" href={LOGIN_URL}>
          Sign in with Discord
        </a>

        <p className="muted small">
          Access is decided by your roles in the configured Discord server.
        </p>
      </div>
    </div>
  );
}
