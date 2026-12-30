// How an account is shown. ':' cannot occur in a GitHub login: src/google.js and saveAccount in src/auth.js use it.
// A file of its own, so that a page can show a name without loading the open world.
export function person(handle) {
  const [kind, id] = handle.split(":");
  if (kind === "removed") return "A removed account"; // worker/forget_account.mjs
  return id === undefined ? `@${handle}` : `${kind === "google" ? "Google" : "GitHub"} user ${id}`;
}
