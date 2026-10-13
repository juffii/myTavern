/** OpenRouter's OAuth PKCE flow (ST secrets.js authorizeOpenRouter / checkOpenRouterAuth). */

const STORAGE = 'mytavern:openrouter-oauth';
const CALLBACK = '/callback/openrouter';

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The authorization page; the code verifier and the connection waiting for the key stay in localStorage. */
export async function openRouterAuthUrl(profileId: string): Promise<string> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  // crypto.subtle exists only in secure contexts (https, localhost); a LAN address over http uses PKCE's plain method
  const method = crypto.subtle ? 'S256' : 'plain';
  const challenge = method === 'S256' ? base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))) : verifier;
  localStorage.setItem(STORAGE, JSON.stringify({ verifier, method, profileId }));
  const callback = new URL(CALLBACK, location.origin);
  return `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callback.href)}&code_challenge=${challenge}&code_challenge_method=${method}`;
}

/** The code OpenRouter came back with ('' when missing), taken off the address; null when this is no callback. */
export function takeOpenRouterCode(): string | null {
  if (location.pathname !== CALLBACK) return null;
  const code = new URLSearchParams(location.search).get('code') ?? '';
  history.replaceState(null, '', '/');
  return code;
}

/** Trades the code for an API key. */
export async function exchangeOpenRouterCode(code: string): Promise<{ key: string; profileId: string }> {
  let saved: { verifier?: string; method?: string; profileId?: string } | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE) ?? 'null');
    localStorage.removeItem(STORAGE);
  } catch {
    saved = null;
  }
  if (!code) throw new Error('OpenRouter authorization code not found in URL');
  if (!saved?.verifier) throw new Error('OpenRouter code verifier not found');
  const res = await fetch('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: saved.verifier, code_challenge_method: saved.method ?? 'S256' }),
  });
  if (!res.ok) throw new Error(`OpenRouter exchange error: ${res.status}`);
  const data = await res.json();
  if (typeof data?.key !== 'string' || !data.key) throw new Error('OpenRouter invalid response');
  return { key: data.key, profileId: String(saved.profileId ?? '') };
}
