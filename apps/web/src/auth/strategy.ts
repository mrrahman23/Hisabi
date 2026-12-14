import { api } from '@/lib/api';

export interface AuthSession {
  accessToken: string;
  expiresAt: number;
}

/**
 * How the app obtains tokens. Development uses DevAuthStrategy; production will add an
 * OIDC (authorization code + PKCE) strategy for Zitadel/Keycloak behind the same interface.
 */
export interface AuthStrategy {
  readonly kind: 'dev' | 'oidc';
  restore(): AuthSession | null;
  signIn(input: { subject: string }): Promise<AuthSession>;
  signOut(): void;
}

const KEY = 'erp.session';

/** Tokens live in sessionStorage: cleared when the tab closes, not shared across tabs. */
export class DevAuthStrategy implements AuthStrategy {
  readonly kind = 'dev' as const;

  restore(): AuthSession | null {
    try {
      const s = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as AuthSession | null;
      return s && s.expiresAt > Date.now() + 30_000 ? s : null;
    } catch {
      return null;
    }
  }

  async signIn({ subject }: { subject: string }): Promise<AuthSession> {
    const r = await api<{ accessToken: string; expiresIn: number }>('/dev/token', { method: 'POST', body: { subject }, anonymous: true });
    const session = { accessToken: r.accessToken, expiresAt: Date.now() + r.expiresIn * 1000 };
    sessionStorage.setItem(KEY, JSON.stringify(session));
    return session;
  }

  signOut(): void {
    sessionStorage.removeItem(KEY);
  }
}
