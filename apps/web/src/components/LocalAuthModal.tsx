import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Lock, Terminal, X } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface LocalAuthModalProps {
  open: boolean;
  databaseReady: boolean;
  hasUsers: boolean;
  signingIn: boolean;
  authError: string | null;
  onClose: () => void;
  onLogin: (email: string, password: string) => Promise<boolean>;
  onRegister: (email: string, displayName: string, password: string) => Promise<boolean>;
  onRetryConnection: () => Promise<boolean>;
}

const DOCKER_START_CMD = 'docker compose --profile ollama up --build';

export function LocalAuthModal({
  open,
  databaseReady,
  hasUsers,
  signingIn,
  authError,
  onClose,
  onLogin,
  onRegister,
  onRetryConnection,
}: LocalAuthModalProps) {
  const trapRef = useFocusTrap(open);
  const [mode, setMode] = useState<'login' | 'register'>(hasUsers ? 'login' : 'register');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setMode(hasUsers ? 'login' : 'register');
    setLocalError(null);
  }, [hasUsers, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!email.trim() || !password) {
      setLocalError('Email and password are required.');
      return;
    }
    if (mode === 'register') {
      if (password.length < 10) {
        setLocalError('Password must be at least 10 characters.');
        return;
      }
      const ok = await onRegister(
        email.trim(),
        displayName.trim() || email.split('@')[0] || 'Workspace Owner',
        password,
      );
      if (ok) onClose();
    } else {
      const ok = await onLogin(email.trim(), password);
      if (ok) onClose();
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(DOCKER_START_CMD);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111318]/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={trapRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="local-auth-title"
        className="w-full max-w-md bg-white border border-[#E2E5E9] shadow-2xl rounded-md overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-[#E2E5E9] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {databaseReady ? (
              <Lock className="w-4 h-4 text-[#1D4ED8]" />
            ) : (
              <Terminal className="w-4 h-4 text-[#1D4ED8]" />
            )}
            <h2
              id="local-auth-title"
              className="font-display text-[17px] font-semibold tracking-[-0.02em] text-[#111318]"
            >
              {!databaseReady
                ? 'Start local Dispatch stack'
                : mode === 'register'
                  ? hasUsers
                    ? 'Create local account'
                    : 'Set up workspace owner'
                  : 'Sign in to Dispatch'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1 text-[#6B7280] hover:text-[#111318] rounded-sm cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!databaseReady ? (
          <div className="p-6 space-y-4">
            <p className="text-[13.5px] leading-relaxed text-[#4B5563]">
              Dispatch runs 100% locally against PostgreSQL, Redis, Temporal, Forgejo, and Ollama (or
              optional Gemini). Start the local Docker Compose stack to unlock the interactive
              board:
            </p>
            <div className="bg-[#111318] text-[#F3F4F6] rounded-sm p-3.5 font-mono text-[12.5px] flex items-center justify-between gap-3">
              <span className="truncate">
                <span className="text-[#9CA3AF] select-none">$ </span>
                {DOCKER_START_CMD}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyCommand()}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] text-[#E5E7EB] hover:text-white border border-[#374151] rounded-xs shrink-0 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#93C5FD]" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <p className="text-[12.5px] text-[#6B7280]">
              Once running, open <span className="font-mono text-[#111318]">http://localhost:3000</span>{' '}
              or click Retry below if PostgreSQL just finished booting.
            </p>
            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-[13px] font-medium text-[#4B5563] hover:text-[#111318] cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={async () => {
                  const ok = await onRetryConnection();
                  if (ok) onClose();
                }}
                className="px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm cursor-pointer"
              >
                Retry connection
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4">
            <p className="text-[13px] text-[#6B7280]">
              {mode === 'register'
                ? 'Credentials are hashed locally with scrypt and stored in your PostgreSQL database.'
                : 'Sign in with your local Dispatch email and password.'}
            </p>

            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-[12.5px] font-medium text-[#111318] mb-1">
                  Display name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Workspace Owner"
                  className="w-full px-3 py-2 text-[14px] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-[12.5px] font-medium text-[#111318] mb-1">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@dispatch.local"
                className="w-full px-3 py-2 text-[14px] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-[12.5px] font-medium text-[#111318] mb-1">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={mode === 'register' ? 10 : 1}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'At least 10 characters' : 'Enter password'}
                className="w-full px-3 py-2 text-[14px] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            {(localError || authError) && (
              <p
                role="alert"
                className="text-[12.5px] text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] px-3 py-2 rounded-sm"
              >
                {localError || authError}
              </p>
            )}

            <div className="pt-2 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setMode((m) => (m === 'login' ? 'register' : 'login'));
                  setLocalError(null);
                }}
                className="text-[12.5px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
              >
                {mode === 'login' ? 'Create an account' : 'Already have an account? Sign in'}
              </button>
              <button
                type="submit"
                disabled={signingIn}
                className="px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm disabled:opacity-50 cursor-pointer"
              >
                {signingIn
                  ? 'Working…'
                  : mode === 'register'
                    ? 'Create account'
                    : 'Sign in'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
