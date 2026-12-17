"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";

import { AuthField, AuthPasswordInput, PasswordStrengthMeter } from "@/features/auth/components/auth-field";
import { api } from "@/lib/api";
import { getStoredSession, saveSession, type SessionUser } from "@/lib/auth";

type ChangePasswordResponse = {
  message: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number | string;
  user: SessionUser;
};

export function ChangePasswordCard({ buttonClassName }: { buttonClassName: string }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const mismatch = confirmPassword.length > 0 && confirmPassword !== newPassword;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      setError("The new passwords do not match.");
      return;
    }
    setLoading(true);
    setError(null);
    setMessage(null);
    try {
      const result = await api.post<ChangePasswordResponse>("/auth/change-password", {
        currentPassword,
        newPassword,
      });
      // Every other session was revoked; keep this one signed in with the fresh tokens.
      if (result.accessToken && result.refreshToken) {
        const stored = getStoredSession();
        saveSession({
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          expiresIn: result.expiresIn,
          user: { ...(stored?.user ?? {}), ...result.user } as SessionUser,
        });
      }
      setMessage(result.message);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to change password");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mt-6 rounded-3xl border border-[#EADFCF] bg-white p-6 shadow-[0_12px_30px_-22px_rgba(18,48,58,0.45)]">
      <h2 className="font-display text-lg font-semibold text-[#12303A]">Change password</h2>
      <p className="mt-2 text-sm text-[#5A6A6F]">
        Enter your current password, then choose a new one. Other devices will be signed out.
      </p>
      <form className="mt-6 space-y-5" onSubmit={(event) => void submit(event)}>
        <AuthField label="Current password" htmlFor="current-password">
          <AuthPasswordInput
            id="current-password"
            required
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
        </AuthField>
        <AuthField label="New password" htmlFor="new-password" hint="At least 8 characters.">
          <AuthPasswordInput
            id="new-password"
            required
            minLength={8}
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
          <PasswordStrengthMeter password={newPassword} />
        </AuthField>
        <AuthField label="Confirm new password" htmlFor="confirm-password">
          <AuthPasswordInput
            id="confirm-password"
            required
            minLength={8}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
          />
          {mismatch ? <p className="mt-1 text-xs text-red-600">Passwords do not match.</p> : null}
        </AuthField>
        {error ? <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
        {message ? (
          <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{message}</p>
        ) : null}
        <button
          type="submit"
          className={`${buttonClassName} w-full`}
          disabled={loading || !currentPassword || newPassword.length < 8 || newPassword !== confirmPassword}
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" /> Updating…
            </>
          ) : (
            "Update password"
          )}
        </button>
      </form>
    </div>
  );
}
