// Security smoke test against a LOCAL Supabase stack, using only the anon key.
//
//   SMOKE_ANON_KEY=<local anon key> npm run smoke:security
//
// Optional env:
//   SMOKE_SUPABASE_URL  default http://127.0.0.1:54321
//   SMOKE_APP_URL       default http://localhost:3000 (for the /api/upload checks;
//                       the app must be running against the same local stack)
//
// Needs both migrations applied (scripts/local-db-setup.sh). Refuses to run
// against anything that is not localhost.

import { createClient, type SupabaseClient } from "@supabase/supabase-js"

const SUPABASE_URL = process.env.SMOKE_SUPABASE_URL || "http://127.0.0.1:54321"
const APP_URL = process.env.SMOKE_APP_URL || "http://localhost:3000"
const ANON_KEY = process.env.SMOKE_ANON_KEY || ""

for (const url of [SUPABASE_URL, APP_URL]) {
  const host = new URL(url).hostname
  if (host !== "127.0.0.1" && host !== "localhost") {
    console.error(`Refusing to run against non-local URL: ${url}`)
    process.exit(1)
  }
}
if (!ANON_KEY) {
  console.error("Set SMOKE_ANON_KEY to the local anon key (supabase status -o env).")
  process.exit(1)
}

const client = (): SupabaseClient =>
  createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
const anon = client()

let failures = 0
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failures++
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message : String(err)}`)
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg)
}
async function rpc<T>(c: SupabaseClient, fn: string, args: Record<string, unknown>) {
  const { data, error } = await c.rpc(fn, args)
  return { data: data as T, error }
}

type Created = { session_id: string; owner_participant_id: string; owner_token: string }
type Bundle = {
  session: { id: string }
  participants: { id: string; name: string; is_owner: boolean }[]
  items: { id: string; name: string; quantity: number }[]
}

async function makeSession(items: { name: string; price: number; quantity: number }[]) {
  const { data, error } = await rpc<Created>(anon, "create_session", {
    p_payload: {
      name: "Smoke test",
      participants: [{ name: "Owner" }, { name: "Friend A" }, { name: "Friend B" }],
      items,
      charges: [],
    },
  })
  if (error) throw new Error(`create_session failed: ${error.message}`)
  const bundle = await rpc<Bundle>(anon, "get_session_bundle", { p_session_id: data.session_id })
  if (bundle.error) throw new Error(bundle.error.message)
  return { created: data, bundle: bundle.data }
}

async function main() {
  const { created, bundle } = await makeSession([
    { name: "Last one", price: 10, quantity: 1 },
    { name: "Pair", price: 6, quantity: 2 },
  ])
  const sid = created.session_id
  const friendA = bundle.participants.find((p) => p.name === "Friend A")!.id
  const friendB = bundle.participants.find((p) => p.name === "Friend B")!.id
  const lastOne = bundle.items.find((i) => i.name === "Last one")!.id
  const pair = bundle.items.find((i) => i.name === "Pair")!.id

  await check("anon select on sessions fails or returns nothing", async () => {
    const { data, error } = await anon.from("sessions").select("id").limit(5)
    assert(error || (data ?? []).length === 0, `got ${data?.length} rows`)
  })

  await check("anon select on every session table fails or returns nothing", async () => {
    for (const t of [
      "participants", "items", "item_assignments", "payments", "receipts",
      "payment_methods", "session_charges", "session_secrets",
    ]) {
      const { data, error } = await anon.from(t).select("*").limit(1)
      assert(error || (data ?? []).length === 0, `${t}: got rows`)
    }
  })

  await check("anon insert into items fails", async () => {
    const { error } = await anon.from("items").insert({ session_id: sid, name: "x", price: 1, quantity: 1 })
    assert(error, "insert succeeded")
  })

  await check("get_session_bundle works with a valid id and has no secrets", async () => {
    const { data, error } = await rpc<Bundle>(anon, "get_session_bundle", { p_session_id: sid })
    assert(!error, error?.message || "")
    assert(data?.session?.id === sid, "wrong session")
    assert(!JSON.stringify(data).includes(created.owner_token), "owner token leaked in bundle")
  })

  await check("get_session_bundle with an unknown id returns nothing", async () => {
    const { data, error } = await rpc(anon, "get_session_bundle", { p_session_id: crypto.randomUUID() })
    assert(!error && data === null, "expected null")
  })

  await check("friend calling verify_payment with a wrong or no token fails", async () => {
    // A friend claims a payment, then tries to verify it themselves.
    const solo = await rpc(anon, "set_solo_qty", {
      p_session_id: sid, p_participant_id: friendA, p_item_id: pair, p_qty: 1,
    })
    assert(!solo.error, `set_solo_qty: ${solo.error?.message}`)
    const claim = await rpc<{ id: string }>(anon, "claim_payment", {
      p_session_id: sid, p_participant_id: friendA, p_amount: 6, p_method: "qr",
      p_item_ids: [pair], p_item_qtys: { [pair]: 1 }, p_group_ids: [],
    })
    assert(!claim.error, `claim_payment: ${claim.error?.message}`)
    for (const token of ["0".repeat(64), "", null]) {
      const { error } = await rpc(anon, "verify_payment", {
        p_session_id: sid, p_owner_token: token, p_payment_id: claim.data.id,
      })
      assert(error, `verify_payment succeeded with token ${JSON.stringify(token)}`)
    }
    const direct = await anon.from("payments").update({ status: "verified" }).eq("id", claim.data.id).select()
    assert(direct.error || (direct.data ?? []).length === 0, "direct update succeeded")
    const ok = await rpc(anon, "verify_payment", {
      p_session_id: sid, p_owner_token: created.owner_token, p_payment_id: claim.data.id,
    })
    assert(!ok.error, `owner verify failed: ${ok.error?.message}`)
  })

  await check("owner token from another session is rejected", async () => {
    const other = await makeSession([{ name: "Other", price: 1, quantity: 1 }])
    const { error } = await rpc(anon, "add_item", {
      p_session_id: sid, p_owner_token: other.created.owner_token,
      p_name: "Sneaky", p_price: 1, p_quantity: 1,
    })
    assert(error, "add_item succeeded with another session's token")
  })

  await check("two concurrent set_solo_qty for the last unit: exactly one wins", async () => {
    for (let round = 0; round < 5; round++) {
      const { created: c, bundle: b } = await makeSession([{ name: "Race", price: 5, quantity: 1 }])
      const item = b.items[0].id
      const [a, bb] = b.participants.filter((p) => !p.is_owner)
      const results = await Promise.all(
        [a.id, bb.id].map((pid) =>
          client().rpc("set_solo_qty", {
            p_session_id: c.session_id, p_participant_id: pid, p_item_id: item, p_qty: 1,
          })
        )
      )
      const wins = results.filter((r) => !r.error).length
      assert(wins === 1, `round ${round}: ${wins} successes`)
    }
  })

  await check("create_share with too large a qty fails", async () => {
    const { error } = await rpc(anon, "create_share", {
      p_session_id: sid, p_participant_id: friendB, p_item_id: lastOne,
      p_qty: 2, p_tagged: [friendA], p_take_from_solo: 0,
    })
    assert(error, "create_share succeeded")
  })

  await check("create_share tagging someone outside the session fails", async () => {
    const { error } = await rpc(anon, "create_share", {
      p_session_id: sid, p_participant_id: friendB, p_item_id: lastOne,
      p_qty: 1, p_tagged: [crypto.randomUUID()], p_take_from_solo: 0,
    })
    assert(error, "create_share succeeded")
  })

  await check("participant id from another session is rejected", async () => {
    const other = await makeSession([{ name: "Other", price: 1, quantity: 1 }])
    const { error } = await rpc(anon, "set_solo_qty", {
      p_session_id: sid, p_participant_id: other.created.owner_participant_id,
      p_item_id: lastOne, p_qty: 1,
    })
    assert(error, "set_solo_qty succeeded")
  })

  await check("claim_legacy_owner does nothing for a session that has a token", async () => {
    const { data } = await rpc(anon, "claim_legacy_owner", {
      p_session_id: sid, p_owner_participant_id: created.owner_participant_id,
    })
    assert(data === null, "minted a second token")
  })

  await check("direct storage upload with the anon key fails", async () => {
    const { error } = await anon.storage
      .from("session-uploads")
      .upload(`${sid}/smoke.png`, new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }))
    assert(error, "upload succeeded")
  })

  await check("uploads are rejected without a valid owner token", async () => {
    for (const ownerToken of [undefined, "0".repeat(64), "not-a-token"]) {
      const res = await fetch(`${APP_URL}/api/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: sid, ownerToken, contentType: "image/png", size: 100 }),
      })
      assert(res.status === 403, `status ${res.status} for token ${JSON.stringify(ownerToken)}`)
    }
    const del = await fetch(`${APP_URL}/api/upload`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sid, ownerToken: "0".repeat(64), url: "x" }),
    })
    assert(del.status === 403, `delete status ${del.status}`)
  })

  await check("uploads work with the owner token, only for allowed types", async () => {
    const bad = await fetch(`${APP_URL}/api/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sid, ownerToken: created.owner_token, contentType: "image/svg+xml" }),
    })
    assert(bad.status === 400, `svg status ${bad.status}`)
    const res = await fetch(`${APP_URL}/api/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sid, ownerToken: created.owner_token, contentType: "image/png", size: 3 }),
    })
    assert(res.status === 200, `status ${res.status}`)
    const { path, token, publicUrl } = await res.json()
    assert(path.startsWith(`${sid}/`), `path ${path}`)
    const up = await anon.storage
      .from("session-uploads")
      .uploadToSignedUrl(path, token, new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }))
    assert(!up.error, `signed upload: ${up.error?.message}`)
    const otherSession = await fetch(`${APP_URL}/api/upload`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: sid,
        ownerToken: created.owner_token,
        url: publicUrl.replace(sid, crypto.randomUUID()),
      }),
    })
    assert(otherSession.status === 400, `cross-session delete status ${otherSession.status}`)
    const del = await fetch(`${APP_URL}/api/upload`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sid, ownerToken: created.owner_token, url: publicUrl }),
    })
    assert(del.status === 200, `delete status ${del.status}`)
  })

  await check("forging an owner user_sessions link without the token fails", async () => {
    const user = client()
    const email = `smoke-${crypto.randomUUID()}@example.com`
    const { error: signUpError } = await user.auth.signUp({ email, password: crypto.randomUUID() })
    assert(!signUpError, `sign up: ${signUpError?.message}`)

    const direct = await user.from("user_sessions").insert({
      user_id: (await user.auth.getUser()).data.user!.id,
      session_id: sid,
      participant_id: created.owner_participant_id,
      role: "owner",
    })
    assert(direct.error, "direct insert succeeded")

    for (const token of [null, "0".repeat(64)]) {
      const { error } = await rpc(user, "link_session_to_account", {
        p_session_id: sid, p_participant_id: created.owner_participant_id, p_owner_token: token,
      })
      assert(error, `link succeeded with token ${JSON.stringify(token)}`)
    }

    // A friend link is allowed, but gives no owner token back.
    const friend = await rpc(user, "link_session_to_account", {
      p_session_id: sid, p_participant_id: friendA, p_owner_token: null,
    })
    assert(!friend.error, `friend link: ${friend.error?.message}`)
    const recovered = await rpc(user, "recover_owner_token", { p_session_id: sid })
    assert(recovered.data === null, "recovered a token as a friend")

    // The owner link works with the real token, and then recovery works.
    const owner = await rpc(user, "link_session_to_account", {
      p_session_id: sid, p_participant_id: created.owner_participant_id,
      p_owner_token: created.owner_token,
    })
    assert(!owner.error, `owner link: ${owner.error?.message}`)
    const back = await rpc(user, "recover_owner_token", { p_session_id: sid })
    assert(back.data === created.owner_token, "recover_owner_token did not return the token")

    const mine = await user.from("user_sessions").select("session_id")
    assert(!mine.error && (mine.data ?? []).length === 1, "could not read own link")
    await user.auth.signOut()
  })

  console.log(failures === 0 ? "\nAll security checks passed." : `\n${failures} check(s) failed.`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
