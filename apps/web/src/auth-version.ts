export const authVersionKey = "echosign:auth-version";

// A successful login always records this non-secret version before accepting
// access. First-time visitors can render both guest pages without the API.
export function hasPreviousLogin() {
  try {
    return localStorage.getItem(authVersionKey) !== null;
  } catch {
    // Let the API surface its storage error on the sign-in form.
    return true;
  }
}
