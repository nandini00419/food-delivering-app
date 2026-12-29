import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { sessionUserFrom } from "../api";
import { DietType, SessionUser } from "../types";

const API_BASE_URL = import.meta.env.VITE_API_URL || "";

const ALLERGEN_OPTIONS = ['nuts', 'dairy', 'gluten', 'soy', 'shellfish', 'eggs'];

interface Props {
  isOpen: boolean;
  user: SessionUser | null;
  token: string | null;
  onClose: () => void;
  onAuthSuccess: (user: SessionUser, token: string) => void;
}

export const AuthProfileModal: React.FC<Props> = ({
  isOpen,
  user,
  token,
  onClose,
  onAuthSuccess,
}) => {
  const [mode, setMode] = useState<'login' | 'signup' | 'profile'>(user ? 'profile' : 'login');
  const [email, setEmail] = useState(user?.email || '');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(user?.name || '');
  const [city, setCity] = useState(user?.city || 'Bengaluru');
  const [address, setAddress] = useState(user?.address || '');
  const [diet, setDiet] = useState<DietType>(user?.diet || 'veg');
  const [allergens, setAllergens] = useState<string[]>(user?.allergens || []);
  const [defaultBudget, setDefaultBudget] = useState<number>(user?.budget || 500);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  if (!isOpen) return null;

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const endpoint =
        mode === "login" ? "/api/auth/login" : mode === "signup" ? "/api/auth/signup" : "/api/profile";
      const method = mode === "profile" ? "PUT" : "POST";
      const body =
        mode === "login"
          ? { email, password }
          : mode === "signup"
            ? {
                email,
                password,
                name,
                city,
                diet,
                allergens,
                budget: defaultBudget,
                default_address: address,
              }
            : {
                name,
                city,
                diet,
                allergens,
                budget: defaultBudget,
                default_address: address,
              };

      const res = await fetch(`${API_BASE_URL}${endpoint}`, {

        method,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });

      const data = await res.json();
      if (!res.ok) {
        const error =
          typeof data.error === "object" && data.error !== null
            ? (data.error as {
                message?: string;
                details?: {
                  fieldErrors?: Record<string, string[] | undefined>;
                  formErrors?: string[];
                };
              })
            : null;
        const validationMessages = [
          ...(error?.details?.formErrors ?? []),
          ...Object.entries(error?.details?.fieldErrors ?? {}).flatMap(([field, messages]) =>
            (messages ?? []).map((message) => `${field.replaceAll("_", " ")}: ${message}`)
          ),
        ];
        const message =
          validationMessages.join(" ") ||
          (typeof data.error === "string" ? data.error : error?.message || "Request failed");
        throw new Error(message);
      }

      const nextUser = sessionUserFrom({
        user: data.user || { id: user?.id, email, name },
        profile: data.profile || {
          city,
          default_address: address,
          diet,
          allergens,
          budget: defaultBudget,
        },
      });
      if (!nextUser.name || nextUser.name === "Guest") nextUser.name = name || user?.name || "Guest";
      if (!nextUser.email) nextUser.email = email || user?.email || "";

      onAuthSuccess(nextUser, data.token || token || "");
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm">
      <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-3xl border border-white/70 bg-white p-5 shadow-2xl shadow-slate-950/20 sm:p-7">
        <div className="mb-5 flex items-center gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-500 to-rose-600 text-white shadow-md shadow-orange-200">
            <Sparkles size={20} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
              {mode === 'login' ? 'Welcome back' : mode === 'signup' ? 'Create your Genie account' : 'Your food preferences'}
            </h2>
            <p className="mt-0.5 text-xs leading-5 text-slate-500">
              {mode === 'login' ? 'Sign in to pick up where you left off.' : mode === 'signup' ? 'A few details help us find meals you’ll love.' : 'Keep your recommendations personal.'}
            </p>
          </div>
          {user && (
            <button type="button" onClick={onClose} aria-label="Close profile" className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700">
              ×
            </button>
          )}
        </div>

        {!user && (
          <div className="mb-5 flex gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setMode('login')}
              className={`flex-1 rounded-lg py-2 text-sm font-bold transition ${
                mode === 'login' ? 'bg-white text-orange-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              onClick={() => setMode('signup')}
              className={`flex-1 rounded-lg py-2 text-sm font-bold transition ${
                mode === 'signup' ? 'bg-white text-orange-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              Sign Up
            </button>
          </div>
        )}

        {error && (
          <div role="alert" className="mb-4 rounded-xl border border-rose-100 bg-rose-50 p-3 text-xs leading-5 text-rose-700">{error}</div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 text-sm">
          {mode !== 'profile' && (
            <>
              <input
                type="email"
                required
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 outline-none transition placeholder:text-slate-400 focus:border-orange-400 focus:bg-white focus:ring-4 focus:ring-orange-100"
              />
              <input
                type="password"
                required
                minLength={mode === 'signup' ? 6 : undefined}
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 outline-none transition placeholder:text-slate-400 focus:border-orange-400 focus:bg-white focus:ring-4 focus:ring-orange-100"
              />
            </>
          )}

          {mode !== 'login' && (
            <>
              <input
                type="text"
                required
                placeholder="Full Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border px-3 py-2"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  placeholder="City (e.g. Bengaluru)"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 outline-none transition placeholder:text-slate-400 focus:border-orange-400 focus:bg-white focus:ring-4 focus:ring-orange-100"
                />
                <input
                  type="number"
                  min={100}
                  step={50}
                  placeholder="Budget (₹)"
                  value={defaultBudget}
                  onChange={(e) => setDefaultBudget(Number(e.target.value))}
                  className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 outline-none transition placeholder:text-slate-400 focus:border-orange-400 focus:bg-white focus:ring-4 focus:ring-orange-100"
                />
              </div>
              <input
                type="text"
                required
                placeholder="Delivery Address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 outline-none transition placeholder:text-slate-400 focus:border-orange-400 focus:bg-white focus:ring-4 focus:ring-orange-100"
              />

              <div>
                <label className="mb-2 block text-xs font-bold text-slate-600">Diet preference</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {(['veg', 'jain', 'eggetarian', 'nonveg'] as DietType[]).map((d) => (
                    <button
                      type="button"
                      key={d}
                      onClick={() => setDiet(d)}
                      className={`rounded-lg border py-1.5 text-xs font-medium capitalize ${
                        diet === d
                          ? 'border-orange-400 bg-orange-50 text-orange-700 shadow-sm'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-orange-200'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-2 block text-xs font-bold text-slate-600">Allergens to exclude</label>
                <div className="flex flex-wrap gap-2">
                  {ALLERGEN_OPTIONS.map((a) => (
                    <label key={a} className="flex items-center gap-1.5 rounded-lg border border-slate-100 bg-slate-50 px-2 py-1.5 text-xs capitalize text-slate-600">
                      <input
                        type="checkbox"
                        checked={allergens.includes(a)}
                        onChange={() => toggleAllergen(a)}
                        className="rounded text-orange-600"
                      />
                      {a}
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-gradient-to-r from-orange-500 to-orange-600 py-3 font-bold text-white shadow-md shadow-orange-200 transition hover:from-orange-600 hover:to-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? 'Saving...' : mode === 'login' ? 'Log In' : mode === 'signup' ? 'Create Account' : 'Save Profile'}
          </button>
        </form>
      </div>
    </div>
  );
};
