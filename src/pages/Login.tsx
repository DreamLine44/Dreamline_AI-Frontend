import { useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { ApiError } from "../lib/api";
import { Logo } from "../components/Logo";
import { Notice, Spinner } from "../components/ui";

const bytes = (s: string) => new TextEncoder().encode(s).length;

export default function Login() {
  const { signIn, signUp } = useAuth();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signup = mode === "signup";

  function validate(): string | null {
    if (signup && (name.trim().length < 2 || name.trim().length > 80)) return "Display name must be 2–80 characters.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "Enter a valid email address.";
    if (signup && password.length < 10) return "Password must be at least 10 characters.";
    if (bytes(password) > 72) return "Password must be at most 72 bytes (about 72 characters).";
    if (!password) return "Enter your password.";
    return null;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = validate();
    if (problem) { setError(problem); return; }
    setBusy(true); setError(null);
    try {
      if (signup) await signUp(name.trim(), email.trim(), password);
      else await signIn(email.trim(), password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally { setBusy(false); }
  }

  return (
    <div className="auth">
      <section className="auth-hero" aria-hidden>
        <div className="auth-hero-inner">
          <span className="brand"><Logo size={34} /> DreamLine AI</span>
          <div className="auth-hero-copy">
            <h2>Plan it. Ask it.<br />Get it done.</h2>
            <p>One assistant for your conversations, plans, research, local questions and project reviews.</p>
            <div className="horizon-art"><span className="sun" /><span className="line" /></div>
          </div>
        </div>
      </section>

      <section className="auth-form-wrap">
        <form className="auth-form" onSubmit={submit} noValidate>
          <span className="brand only-mobile"><Logo size={28} /> DreamLine AI</span>
          <h1>{signup ? "Create your account" : "Welcome back"}</h1>
          <p className="muted">{signup ? "Start chatting in under a minute." : "Sign in to pick up where you left off."}</p>

          {error && <Notice tone="error">{error}</Notice>}

          {signup && (
            <label className="field">Display name
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} />
            </label>
          )}
          <label className="field">Email
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" />
          </label>
          <label className="field">Password
            <span className="input-group">
              <input className="input" type={show ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)}
                autoComplete={signup ? "new-password" : "current-password"} />
              <button type="button" className="icon-btn" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"}>
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </span>
            {signup && <small className="muted">At least 10 characters.</small>}
          </label>

          <button className="btn primary block" disabled={busy}>
            {busy ? <Spinner /> : signup ? "Create account" : "Sign in"}
          </button>
          <p className="muted center">
            {signup ? "Already have an account?" : "New to DreamLine AI?"}{" "}
            <button type="button" className="link" onClick={() => { setMode(signup ? "signin" : "signup"); setError(null); }}>
              {signup ? "Sign in" : "Create an account"}
            </button>
          </p>
        </form>
      </section>
    </div>
  );
}
