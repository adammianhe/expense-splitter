// Turn any thrown value into a short message that is safe to show a user.
// Network failures get a plain "check your connection" line. Messages raised
// by our own RPCs (for example "Only the session owner can do this") are
// already written for people, so they pass through.

const NETWORK_RE = /failed to fetch|networkerror|network request failed|load failed|fetch failed|err_network|timed? ?out/i
const TECHNICAL_RE = /^(PGRST|JWT|42P|22P|23502)|violates|syntax error|relation .* does not exist|function .* does not exist/i

export const NETWORK_ERROR_MESSAGE =
  "Can't reach the server. Check your connection and try again."

export function friendlyError(
  err: unknown,
  fallback = "Something went wrong. Please try again."
): string {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err && typeof err === "object" && "message" in err
          ? String((err as { message: unknown }).message)
          : ""
  const text = message.trim()
  if (!text) return fallback
  if (NETWORK_RE.test(text)) return NETWORK_ERROR_MESSAGE
  const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : ""
  if (TECHNICAL_RE.test(text) || TECHNICAL_RE.test(code)) return fallback
  return text
}
