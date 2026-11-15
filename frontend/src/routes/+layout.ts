// A client-side app behind the same-origin API proxy. Without SSR there is no logged-out
// flash before `/api/auth/me` answers, and no need to forward the session cookie from a
// server-side render to the backend.
export const ssr = false;
