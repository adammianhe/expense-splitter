import type { Metadata } from "next"
import { WifiOff } from "lucide-react"
import RetryButton from "./RetryButton"

export const metadata: Metadata = {
  title: "Offline - Splitto",
}

// Shown by the service worker when a page cannot load because the device is
// offline. Precached at build time, so it must stay static.
export default function OfflinePage() {
  return (
    <main className="min-h-dvh flex items-center justify-center px-6 bg-white">
      <div className="max-w-sm text-center space-y-4">
        <WifiOff size={40} className="mx-auto text-gray-400" />
        <h1 className="text-2xl font-bold text-gray-900">You are offline</h1>
        <p className="text-gray-600">Reconnect to keep splitting.</p>
        <RetryButton />
      </div>
    </main>
  )
}
