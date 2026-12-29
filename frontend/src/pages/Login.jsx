import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowLeft, Boxes, Eye, EyeOff, KeyRound, Loader2, LogIn, MailCheck, UserPlus } from "lucide-react";
import { toast } from "sonner";
import {
  signIn,
  signUp,
  confirmSignUp,
  resendSignUpCode,
  resetPassword,
  confirmResetPassword,
  confirmSignIn,
} from "aws-amplify/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth, COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID, COGNITO_IDENTITY_POOL_ID } from "@/auth";

const PASSWORD_RULES = [
  { test: (p) => p.length >= 8, label: "8+ characters" },
  { test: (p) => /[a-z]/.test(p), label: "lowercase" },
  { test: (p) => /[A-Z]/.test(p), label: "uppercase" },
  { test: (p) => /\d/.test(p), label: "number" },
];

const errorText = (e) => {
  const name = e?.name || "";
  if (name === "NotAuthorizedException") return e.message || "Incorrect email or password.";
  if (name === "UserNotFoundException") return "No account found with this email.";
  if (name === "UsernameExistsException") return "An account with this email already exists. Sign in instead.";
  if (name === "CodeMismatchException") return "That code is not correct. Check your email and try again.";
  if (name === "ExpiredCodeException") return "That code has expired. Request a new one.";
  if (name === "LimitExceededException") return "Too many attempts. Please wait a moment and try again.";
  if (name === "InvalidPasswordException") return e.message || "Password does not meet the requirements.";
  return e?.message || "Something went wrong. Please try again.";
};

const PasswordField = ({ id, label, value, onChange, testId, autoComplete, show, setShow }) => (
  <div className="space-y-1.5">
    <Label htmlFor={id} className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
      {label}
    </Label>
    <div className="relative">
      <Input
        id={id}
        data-testid={testId}
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        required
        className="border-border bg-background/60 pr-10 font-mono text-sm text-slate-100 focus-visible:ring-primary"
      />
      <button
        type="button"
        data-testid={`${testId}-toggle`}
        onClick={() => setShow(!show)}
        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-slate-200"
        aria-label={show ? "Hide password" : "Show password"}
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  </div>
);

const PasswordHints = ({ password }) => (
  <div data-testid="password-rules" className="flex flex-wrap gap-1.5">
    {PASSWORD_RULES.map((r) => {
      const ok = r.test(password);
      return (
        <span
          key={r.label}
          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
            ok ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400" : "border-border bg-background/40 text-muted-foreground"
          }`}
        >
          {r.label}
        </span>
      );
    })}
  </div>
);

const TITLES = {
  signIn: { title: "Sign in", sub: "Use your Emerion account to continue." },
  signUp: { title: "Create account", sub: "Register with your email address." },
  confirmSignUp: { title: "Verify your email", sub: "Enter the code we sent to your email." },
  forgot: { title: "Reset password", sub: "We'll email you a code to reset it." },
  resetConfirm: { title: "Choose a new password", sub: "Enter the code from your email and a new password." },
  newPassword: { title: "Set a new password", sub: "Your account requires a new password before continuing." },
};

export default function Login() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [view, setView] = useState("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);

  useEffect(() => {
    if (!auth.isLoading && auth.isAuthenticated) navigate("/", { replace: true });
  }, [auth.isLoading, auth.isAuthenticated, navigate]);

  const go = (next) => {
    setView(next);
    setError(null);
    setInfo(null);
    setCode("");
    setConfirmPassword("");
    if (next !== "confirmSignUp") setPassword((p) => (next === "signIn" ? p : ""));
  };

  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const finishSignIn = async () => {
    await auth.refresh();
    toast.success("Signed in");
    navigate("/", { replace: true });
  };

  const handleNextStep = async (nextStep) => {
    switch (nextStep?.signInStep) {
      case "DONE":
        await finishSignIn();
        break;
      case "CONFIRM_SIGN_UP":
        try {
          await resendSignUpCode({ username: email.trim() });
        } catch {
          // a code may already be on its way
        }
        go("confirmSignUp");
        setInfo("Your email is not verified yet. We sent you a new code.");
        break;
      case "CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED":
        go("newPassword");
        break;
      case "RESET_PASSWORD":
        await resetPassword({ username: email.trim() });
        go("resetConfirm");
        setInfo("A password reset is required. We emailed you a code.");
        break;
      default:
        throw new Error(`Additional sign-in step required (${nextStep?.signInStep}). Contact an administrator.`);
    }
  };

  const onSignIn = (e) => {
    e.preventDefault();
    run(async () => {
      const { nextStep } = await signIn({ username: email.trim(), password });
      await handleNextStep(nextStep);
    });
  };

  const onSignUp = (e) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    if (!PASSWORD_RULES.every((r) => r.test(password))) {
      setError("Password does not meet the requirements.");
      return;
    }
    run(async () => {
      const { nextStep } = await signUp({
        username: email.trim(),
        password,
        options: { userAttributes: { email: email.trim() } },
      });
      if (nextStep?.signUpStep === "DONE") {
        const res = await signIn({ username: email.trim(), password });
        await handleNextStep(res.nextStep);
        return;
      }
      go("confirmSignUp");
      setInfo(`We sent a verification code to ${email.trim()}.`);
    });
  };

  const onConfirmSignUp = (e) => {
    e.preventDefault();
    run(async () => {
      await confirmSignUp({ username: email.trim(), confirmationCode: code.trim() });
      if (password) {
        const { nextStep } = await signIn({ username: email.trim(), password });
        await handleNextStep(nextStep);
      } else {
        go("signIn");
        setInfo("Email verified. You can sign in now.");
      }
    });
  };

  const onResendCode = () =>
    run(async () => {
      await resendSignUpCode({ username: email.trim() });
      setInfo("A new code is on its way.");
    });

  const onForgot = (e) => {
    e.preventDefault();
    run(async () => {
      await resetPassword({ username: email.trim() });
      go("resetConfirm");
      setInfo(`If an account exists for ${email.trim()}, a reset code was sent.`);
    });
  };

  const onResetConfirm = (e) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    run(async () => {
      await confirmResetPassword({
        username: email.trim(),
        confirmationCode: code.trim(),
        newPassword: password,
      });
      const { nextStep } = await signIn({ username: email.trim(), password });
      await handleNextStep(nextStep);
    });
  };

  const onNewPassword = (e) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    run(async () => {
      const { nextStep } = await confirmSignIn({ challengeResponse: password });
      await handleNextStep(nextStep);
    });
  };

  const emailField = (
    <div className="space-y-1.5">
      <Label htmlFor="email" className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
        Email
      </Label>
      <Input
        id="email"
        data-testid={view === "signUp" ? "register-email-input" : "login-email-input"}
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        autoComplete="email"
        placeholder="name@company.com"
        required
        className="border-border bg-background/60 font-mono text-sm text-slate-100 placeholder:text-muted-foreground focus-visible:ring-primary"
      />
    </div>
  );

  const codeField = (
    <div className="space-y-1.5">
      <Label htmlFor="code" className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
        Verification code
      </Label>
      <Input
        id="code"
        data-testid="auth-code-input"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\s/g, ""))}
        placeholder="123456"
        required
        className="border-border bg-background/60 text-center font-mono text-lg tracking-[0.5em] text-slate-100 placeholder:text-muted-foreground focus-visible:ring-primary"
      />
    </div>
  );

  const submit = (label, Icon, testId) => (
    <Button
      type="submit"
      data-testid={testId}
      disabled={busy}
      className="w-full gap-2 bg-primary font-mono text-xs font-semibold text-primary-foreground hover:bg-primary/90 active:scale-[0.98]"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
      {label}
    </Button>
  );

  const pwProps = { show: showPassword, setShow: setShowPassword };
  const { title, sub } = TITLES[view];

  return (
    <div className="relative flex min-h-screen flex-col bg-background">
      <div className="tac-grid pointer-events-none absolute inset-0 opacity-30" />

      <header className="relative z-10 mx-auto flex h-16 w-full max-w-7xl items-center justify-between px-4 sm:h-20 sm:px-6 lg:px-10">
        <Link to="/" data-testid="login-brand-link" className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-md border border-primary/30 bg-primary/10 text-primary">
            <Boxes className="h-5 w-5" />
          </div>
          <div className="font-mono text-sm font-bold tracking-tight text-slate-50 sm:text-base">
            EMERION WEB<span className="text-primary"> // </span>RELEASES
          </div>
        </Link>
        <Link
          to="/"
          data-testid="login-back-link"
          className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground transition-colors hover:text-slate-200"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to releases
        </Link>
      </header>

      <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-10">
        <motion.div
          key={view}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: "easeOut" }}
          data-testid="login-card"
          className="w-full max-w-md rounded-xl border border-border bg-card/90 p-6 shadow-2xl backdrop-blur-xl sm:p-8"
        >
          {(view === "signIn" || view === "signUp") && (
            <div className="mb-6 grid grid-cols-2 gap-1 rounded-lg border border-border bg-background/50 p-1">
              {[
                ["signIn", "SIGN IN", "login-tab-sign-in"],
                ["signUp", "CREATE ACCOUNT", "login-tab-sign-up"],
              ].map(([v, label, testId]) => (
                <button
                  key={v}
                  type="button"
                  data-testid={testId}
                  onClick={() => go(v)}
                  className={`rounded-md py-2 font-mono text-[11px] font-semibold tracking-wider transition-colors ${
                    view === v ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <h1 data-testid="login-title" className="font-mono text-2xl font-bold tracking-tight text-slate-50">
            {title}
          </h1>
          <p className="mt-1 font-sans text-sm text-muted-foreground">{sub}</p>

          {info && (
            <div data-testid="login-info" className="mt-5 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 font-sans text-xs text-primary">
              {info}
            </div>
          )}
          {error && (
            <div data-testid="login-error" className="mt-5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 font-sans text-xs text-destructive">
              {error}
            </div>
          )}

          {view === "signIn" && (
            <form onSubmit={onSignIn} className="mt-6 space-y-4">
              {emailField}
              <PasswordField id="password" label="Password" value={password} onChange={setPassword} testId="login-password-input" autoComplete="current-password" {...pwProps} />
              <div className="flex justify-end">
                <button type="button" data-testid="login-forgot-password-link" onClick={() => go("forgot")} className="font-mono text-[11px] text-primary hover:underline">
                  Forgot password?
                </button>
              </div>
              {submit("SIGN IN", LogIn, "login-submit-button")}
              <p className="text-center font-sans text-xs text-muted-foreground">
                No account?{" "}
                <button type="button" data-testid="login-register-link" onClick={() => go("signUp")} className="text-primary hover:underline">
                  Create one
                </button>
              </p>
            </form>
          )}

          {view === "signUp" && (
            <form onSubmit={onSignUp} className="mt-6 space-y-4">
              {emailField}
              <PasswordField id="new-password" label="Password" value={password} onChange={setPassword} testId="register-password-input" autoComplete="new-password" {...pwProps} />
              <PasswordHints password={password} />
              <PasswordField id="confirm-password" label="Confirm password" value={confirmPassword} onChange={setConfirmPassword} testId="register-password-confirm-input" autoComplete="new-password" {...pwProps} />
              {submit("CREATE ACCOUNT", UserPlus, "register-submit-button")}
              <p className="text-center font-sans text-xs text-muted-foreground">
                Already registered?{" "}
                <button type="button" data-testid="register-login-link" onClick={() => go("signIn")} className="text-primary hover:underline">
                  Sign in
                </button>
              </p>
            </form>
          )}

          {view === "confirmSignUp" && (
            <form onSubmit={onConfirmSignUp} className="mt-6 space-y-4">
              <div className="font-mono text-xs text-slate-300">{email}</div>
              {codeField}
              {submit("VERIFY EMAIL", MailCheck, "confirm-signup-submit-button")}
              <div className="flex items-center justify-between font-sans text-xs">
                <button type="button" data-testid="resend-code-button" onClick={onResendCode} disabled={busy} className="text-primary hover:underline">
                  Resend code
                </button>
                <button type="button" data-testid="confirm-back-to-sign-in" onClick={() => go("signIn")} className="text-muted-foreground hover:text-slate-200">
                  Back to sign in
                </button>
              </div>
            </form>
          )}

          {view === "forgot" && (
            <form onSubmit={onForgot} className="mt-6 space-y-4">
              {emailField}
              {submit("SEND RESET CODE", KeyRound, "forgot-submit-button")}
              <button type="button" data-testid="forgot-back-to-sign-in" onClick={() => go("signIn")} className="w-full text-center font-sans text-xs text-muted-foreground hover:text-slate-200">
                Back to sign in
              </button>
            </form>
          )}

          {view === "resetConfirm" && (
            <form onSubmit={onResetConfirm} className="mt-6 space-y-4">
              <div className="font-mono text-xs text-slate-300">{email}</div>
              {codeField}
              <PasswordField id="reset-password" label="New password" value={password} onChange={setPassword} testId="reset-password-input" autoComplete="new-password" {...pwProps} />
              <PasswordHints password={password} />
              <PasswordField id="reset-confirm-password" label="Confirm new password" value={confirmPassword} onChange={setConfirmPassword} testId="reset-password-confirm-input" autoComplete="new-password" {...pwProps} />
              {submit("RESET PASSWORD", KeyRound, "reset-submit-button")}
              <button type="button" data-testid="reset-back-to-sign-in" onClick={() => go("signIn")} className="w-full text-center font-sans text-xs text-muted-foreground hover:text-slate-200">
                Back to sign in
              </button>
            </form>
          )}

          {view === "newPassword" && (
            <form onSubmit={onNewPassword} className="mt-6 space-y-4">
              <PasswordField id="challenge-password" label="New password" value={password} onChange={setPassword} testId="new-password-input" autoComplete="new-password" {...pwProps} />
              <PasswordHints password={password} />
              <PasswordField id="challenge-confirm-password" label="Confirm new password" value={confirmPassword} onChange={setConfirmPassword} testId="new-password-confirm-input" autoComplete="new-password" {...pwProps} />
              {submit("SAVE PASSWORD", KeyRound, "new-password-submit-button")}
            </form>
          )}
          <div data-testid="cognito-pool-info" className="mt-6 space-y-0.5 border-t border-border pt-4 font-mono text-[10px] leading-relaxed text-muted-foreground">
            <div>
              User pool: <span data-testid="cognito-user-pool-id" className="text-slate-300">{COGNITO_USER_POOL_ID}</span>
            </div>
            <div>
              App client: <span data-testid="cognito-client-id" className="text-slate-300">{COGNITO_CLIENT_ID}</span>
            </div>
            <div>
              Identity pool: <span data-testid="cognito-identity-pool-id" className="text-slate-300">{COGNITO_IDENTITY_POOL_ID}</span>
            </div>
            <div>
              Identity:{" "}
              <span data-testid="cognito-identity-status" className={auth.identityId ? "text-emerald-400" : "text-amber-400"}>
                {auth.identityId || (auth.identityError ? `unavailable (${auth.identityError})` : "…")}
              </span>
            </div>
          </div>
        </motion.div>
      </main>
    </div>
  );
}
