import Link from "next/link"

export default function SiteFooter() {
  return (
    <footer className="h-14 flex items-center justify-center gap-5 text-xs text-gray-400">
      <Link href="/privacy" className="hover:text-gray-700">
        Privacy
      </Link>
      <Link href="/terms" className="hover:text-gray-700">
        Terms
      </Link>
    </footer>
  )
}
