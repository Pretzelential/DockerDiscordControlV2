import type { ReactNode } from 'react';

import type { SessionUser } from '../lib/types';

import { Button } from './ui';

export interface NavItem {
  path: string;
  label: string;
}

export function Layout({
  user,
  nav,
  currentPath,
  onNavigate,
  onLogout,
  botReady,
  children,
}: {
  user: SessionUser;
  nav: NavItem[];
  currentPath: string;
  onNavigate: (path: string) => void;
  onLogout: () => void;
  botReady: boolean;
  children: ReactNode;
}) {
  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ⬢
          </span>
          <span>DockerDiscordControl</span>
        </div>

        <nav className="nav">
          {nav.map((item) => (
            <button
              key={item.path}
              type="button"
              className={`nav-item${currentPath === item.path ? ' nav-item-active' : ''}`}
              onClick={() => onNavigate(item.path)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="topbar-right">
          <span
            className={`bot-dot ${botReady ? 'bot-dot-on' : 'bot-dot-off'}`}
            title={botReady ? 'Discord bot connected' : 'Discord bot offline'}
          />
          <span className="user">
            {user.avatarUrl && <img src={user.avatarUrl} alt="" width={24} height={24} />}
            <span>{user.displayName}</span>
            <span className={`role-chip role-${user.role}`}>{user.role}</span>
          </span>
          <Button variant="ghost" onClick={onLogout}>
            Sign out
          </Button>
        </div>
      </header>

      <main className="content">{children}</main>
    </div>
  );
}
