/**
 * Resolve the phone number behind a Firebase ID token via the Identity Toolkit
 * lookup endpoint (Firebase checks the token signature for us).
 * shortcut: one HTTP call per verification; switch to local JWKS verify if volume grows.
 */
export async function firebasePhoneFromIdToken(apiKey: string, idToken: string) {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken }),
    },
  );
  if (!res.ok) return null;
  const json = (await res.json().catch(() => ({}))) as { users?: { phoneNumber?: string }[] };
  return json.users?.[0]?.phoneNumber ?? null;
}
