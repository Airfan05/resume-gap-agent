let pending;

export function me() {
  if (!pending) {
    pending = fetch("/api/me")
      .then((res) => (res.ok ? res.json() : { username: "" }))
      .then((data) => data.username || "")
      .catch(() => "");
  }
  return pending;
}
