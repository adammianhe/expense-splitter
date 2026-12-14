import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { LEGAL_LAST_UPDATED } from "@/lib/site"

// Shared layout for the privacy and terms pages: readable width, plain text,
// a link back home at the top and bottom.
export default function LegalPage({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <main className="min-h-dvh bg-white px-5 py-8">
      <div className="max-w-2xl mx-auto">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-600 hover:text-gray-900"
        >
          <ArrowLeft size={16} />
          Back to Splitto
        </Link>

        <h1 className="mt-6 text-3xl font-bold text-gray-900">{title}</h1>
        <p className="mt-1 text-sm text-gray-500">Last updated {LEGAL_LAST_UPDATED}</p>

        <div className="mt-8 space-y-8 text-[15px] leading-relaxed text-gray-700 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-gray-900 [&_h2]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1.5 [&_p+p]:mt-3 [&_p+ul]:mt-2 [&_ul+p]:mt-3 [&_a]:underline [&_a]:text-gray-900">
          {children}
        </div>

        <div className="mt-12 border-t border-gray-100 pt-6">
          <Link href="/" className="text-sm font-medium text-gray-600 hover:text-gray-900">
            Back to home
          </Link>
        </div>
      </div>
    </main>
  )
}
