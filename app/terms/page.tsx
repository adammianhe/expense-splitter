import type { Metadata } from "next"
import Link from "next/link"
import LegalPage from "@/components/legal/LegalPage"
import { CONTACT_EMAIL, SITE_NAME } from "@/lib/site"

export const metadata: Metadata = {
  title: `Terms - ${SITE_NAME}`,
  description: `The short terms for using ${SITE_NAME}.`,
}

export default function TermsPage() {
  return (
    <LegalPage title="Terms">
      <section>
        <p>
          By using {SITE_NAME} you agree to these terms. They are short on
          purpose.
        </p>
      </section>

      <section>
        <h2>What the app does</h2>
        <p>
          {SITE_NAME} helps a group work out who owes what for a shared bill.
          It is a calculator and a checklist. It does not process payments,
          does not hold or move money, and is not a bank or payment service.
          When someone marks a payment as paid, that is only their own note.
        </p>
      </section>

      <section>
        <h2>Your responsibility</h2>
        <ul>
          <li>You are responsible for the items, prices and charges you enter. Check them against the real receipt.</li>
          <li>Settling up happens between you and your friends, outside the app. We are not part of that and cannot step in if someone does not pay.</li>
          <li>Anyone with a bill link can see it. Only share links with people you trust.</li>
          <li>Do not upload images or type text that is illegal, abusive, or that you have no right to share.</li>
        </ul>
      </section>

      <section>
        <h2>No warranty</h2>
        <p>
          The app is provided as is, without any warranty. We try to keep the
          numbers right and the app running, but we cannot promise it will be
          free of errors or always available. To the extent the law allows, we
          are not liable for any loss that comes from using it, including
          wrong totals or unpaid amounts.
        </p>
      </section>

      <section>
        <h2>Changes and removal</h2>
        <p>
          We may change the app or these terms. We may remove content or limit
          access if it is used for abuse.
        </p>
      </section>

      <section>
        <h2>Privacy and contact</h2>
        <p>
          See the <Link href="/privacy">privacy page</Link> for what we store.
          Questions: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>
      </section>
    </LegalPage>
  )
}
