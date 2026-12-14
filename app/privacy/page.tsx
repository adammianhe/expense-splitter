import type { Metadata } from "next"
import LegalPage from "@/components/legal/LegalPage"
import { CONTACT_EMAIL, SITE_NAME } from "@/lib/site"

export const metadata: Metadata = {
  title: `Privacy - ${SITE_NAME}`,
  description: `What ${SITE_NAME} stores, who can see it, and how to ask for deletion.`,
}

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy">
      <section>
        <p>
          {SITE_NAME} helps a group split a bill. This page explains, in plain
          words, what the app stores, where it is kept, and who can see it.
        </p>
      </section>

      <section>
        <h2>Accounts</h2>
        <p>
          Friends who join a bill do not need an account. They open the link
          and pick or type a name.
        </p>
        <p>
          The person who creates a bill (the owner) can choose to sign in, with
          Google or with an email address. Signing in only lets the owner see
          their bills and keep owner access on another device. It is optional.
        </p>
        <p>
          If you choose Google, Google&apos;s sign-in window tells us your
          email address, name and Google account id, which are kept with your
          account. When you open the sign-in window, your browser loads
          Google&apos;s sign-in code from Google, so Google can see that you
          visited the sign-in screen of this site, under Google&apos;s own
          privacy policy.
        </p>
      </section>

      <section>
        <h2>What we store</h2>
        <ul>
          <li>The session name, item names, quantities and prices, and any tax, service or other charges.</li>
          <li>The participant names people type in. These can be nicknames, they do not have to be real names.</li>
          <li>Which items each person ticked or shared.</li>
          <li>
            Payment records: who says they have paid, how much, and how (QR
            transfer or cash), and whether the owner has confirmed it. The app
            does not see your bank account and does not move any money.
          </li>
          <li>Receipt photos and payment QR images that the owner uploads.</li>
          <li>
            If the owner signs in: their email address, a sign-in account id,
            and a list of which bills are linked to that account.
          </li>
        </ul>
        <p>
          Your browser also keeps a few things on your own device (local
          storage): which bills you opened, which name you picked in each bill,
          and, for owners, a secret owner key that proves you created the bill.
          Clearing your browser data removes these.
        </p>
      </section>

      <section>
        <h2>Who can see a bill</h2>
        <p>
          Anyone who has the link to a bill can open it and see everything in
          it: items, prices, names, who ticked what, payment status, receipt
          photos and the payment QR. The link contains a long random code that
          is hard to guess, but it works like a password. Only share it with
          the people at the table. Do not post it publicly.
        </p>
        <p>
          Receipt photos and QR images are stored in a storage folder that can
          be read by anyone who knows the exact file address. The addresses are
          random and only appear inside the bill, but the files are not
          private. Do not upload anything you would not show to the group.
        </p>
        <p>
          Only the owner (with the owner key, or by signing in to the account
          that created the bill) can edit items, confirm payments or upload
          images.
        </p>
      </section>

      <section>
        <h2>Analytics</h2>
        <p>
          We use PostHog to understand how the app is used and to catch
          errors. When it is turned on, your browser sends PostHog:
        </p>
        <ul>
          <li>Pages you visit, including the bill address (which contains the bill code).</li>
          <li>
            Clicks on buttons and links, including the text on what you
            clicked. This is PostHog&apos;s automatic capture, which can
            include item or participant names shown on a button.
          </li>
          <li>
            A few app events: a bill was created (with the number of items and
            people, and whether it has charges or a QR), someone joined a bill
            (and whether they are the owner), a payment was marked (with its
            method and amount), and a payment was confirmed.
          </li>
          <li>Error messages and technical details when something crashes.</li>
          <li>
            Standard browser and device information, and an approximate
            location that PostHog works out from your IP address.
          </li>
          <li>If an owner signs in: their account id and email address, so their visits are grouped together.</li>
        </ul>
        <p>
          PostHog sets a random id in your browser (a cookie and local
          storage) to tell visits apart.
        </p>
      </section>

      <section>
        <h2>Where data is kept</h2>
        <p>
          Bill data, uploaded images and sign-in accounts are stored with
          Supabase. The website is hosted on Vercel. Analytics go to PostHog.
          Google handles Google sign-in. These services process the data on
          our behalf to run the app.
        </p>
      </section>

      <section>
        <h2>How long we keep it</h2>
        <p>
          Bills are kept until someone asks us to delete them. There is no
          automatic expiry today, and there is no delete button for a whole
          bill yet.
        </p>
        <p>
          Once a week an automatic job removes uploaded receipt photos and QR
          images whose bill no longer exists in our database (for example
          after we deleted a bill on request). It does not delete bills, and
          it does not touch images that belong to a bill that still exists.
        </p>
      </section>

      <section>
        <h2>Asking for deletion or a copy</h2>
        <p>
          Email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>{" "}with the
          bill link (or the email address of your account) and tell us what you
          want removed. We may ask you to show that you are part of that bill,
          for example by sending the request from the owner&apos;s signed-in
          email.
        </p>
      </section>

      <section>
        <h2>Changes</h2>
        <p>
          If the app starts storing something new, we will update this page and
          the date at the top.
        </p>
      </section>
    </LegalPage>
  )
}
