"use client"

// The service worker serves this page in place of the one that failed, so the
// address bar still shows the original page. Reloading retries it.
export default function RetryButton() {
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="inline-block w-full bg-black text-white py-3 rounded-xl font-semibold hover:bg-gray-800 transition"
    >
      Try again
    </button>
  )
}
