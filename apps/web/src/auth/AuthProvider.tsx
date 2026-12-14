import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { configureApi } from '@/lib/api';
import { type AuthSession, type AuthStrategy, DevAuthStrategy } from './strategy';

interface AuthContextValue {
  isAuthenticated: boolean;
  strategy: AuthStrategy['kind'];
  signIn: (input: { subject: string }) => Promise<void>;
  signOut: () => void;
}
const Ctx = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children, strategy = new DevAuthStrategy() }: { children: ReactNode; strategy?: AuthStrategy }) {
  const qc = useQueryClient();
  const [session, setSession] = useState<AuthSession | null>(() => strategy.restore());
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const signOut = useCallback(() => {
    strategy.signOut();
    setSession(null);
    qc.clear();
  }, [qc, strategy]);

  // Configure synchronously so the very first queries carry the token.
  configureApi({
    getToken: () => (sessionRef.current && sessionRef.current.expiresAt > Date.now() ? sessionRef.current.accessToken : null),
    onUnauthorized: signOut,
  });

  const signIn = useCallback(
    async (input: { subject: string }) => {
      qc.clear();
      const s = await strategy.signIn(input);
      sessionRef.current = s;
      setSession(s);
    },
    [qc, strategy],
  );

  const value = useMemo(
    () => ({ isAuthenticated: !!session, strategy: strategy.kind, signIn, signOut }),
    [session, strategy.kind, signIn, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
